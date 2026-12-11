//! The front against a stand-in Core (a Unix socket that answers HTTP) and a stand-in `yoke-auth` that
//! accepts admin/admin. Nothing here needs a Yoke instance or PAM.

use std::path::{Path, PathBuf};
use std::time::Duration;

use bezel_front::portal::Portal;
use bezel_front::{Config, Pages, relative, serve};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream, UnixListener};

fn scratch(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("bezel-front-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// The stand-in Core: answers with the request line and the cookies it saw.
async fn fake_core(sock: &Path) {
    let listener = UnixListener::bind(sock).unwrap();
    tokio::spawn(async move {
        loop {
            let (mut s, _) = listener.accept().await.unwrap();
            tokio::spawn(async move {
                let head = read_head(&mut s).await;
                let line = head.lines().next().unwrap_or_default().to_string();
                let cookie = head.lines().find_map(|l| l.strip_prefix("cookie: ")).unwrap_or("-").to_string();
                let body = format!("{line} cookie={cookie}");
                let res = format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                s.write_all(res.as_bytes()).await.unwrap();
            });
        }
    });
}

async fn read_head(s: &mut (impl AsyncReadExt + Unpin)) -> String {
    let mut head = Vec::new();
    let mut byte = [0u8; 1];
    while !head.ends_with(b"\r\n\r\n") {
        if s.read(&mut byte).await.unwrap() == 0 {
            break;
        }
        head.push(byte[0]);
    }
    String::from_utf8_lossy(&head).into_owned()
}

/// A `yoke-auth` that is a script: the account, a zero byte and the secret on stdin.
fn fake_auth(dir: &Path) -> PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let auth = dir.join("fake-auth");
    std::fs::write(
        &auth,
        "#!/bin/sh\n[ \"$1\" = --probe ] && exit 0\nin=$(tr '\\000' ':')\n[ \"$in\" = admin:admin ] && exit 0\nexit 1\n",
    )
    .unwrap();
    std::fs::set_permissions(&auth, std::fs::Permissions::from_mode(0o755)).unwrap();
    auth
}

async fn front(name: &str) -> String {
    let dir = scratch(name);
    let sock = dir.join("web.sock");
    fake_core(&sock).await;
    let pages = dir.join("web");
    std::fs::create_dir_all(pages.join("assets")).unwrap();
    std::fs::write(pages.join("index.html"), "the site").unwrap();
    std::fs::write(pages.join("assets/app-1234.js"), "code").unwrap();
    std::fs::write(dir.join("secret"), "not a page").unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap().to_string();
    let portal = Portal::new(Some(fake_auth(&dir)), None, Duration::from_secs(3600), vec!["device.lan".into()]);
    tokio::spawn(serve(listener, Config { channel: sock, pages: Pages::Dir(pages), portal }));
    addr
}

struct Reply {
    status: u16,
    head: String,
    body: String,
}

impl Reply {
    fn header(&self, name: &str) -> Option<&str> {
        let name = name.to_ascii_lowercase();
        self.head.lines().find_map(|l| {
            let (k, v) = l.split_once(':')?;
            (k.to_ascii_lowercase() == name).then(|| v.trim())
        })
    }

    fn session(&self) -> String {
        let c = self.header("set-cookie").expect("a cookie is set");
        c.split(';').next().unwrap().to_owned()
    }
}

/// One request on its own connection. `extra` is header lines, each ending in `\r\n`.
async fn request(addr: &str, method: &str, path: &str, extra: &str, body: &str) -> Reply {
    let mut s = TcpStream::connect(addr).await.unwrap();
    let req = format!(
        "{method} {path} HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\n{extra}Content-Length: {}\r\n\r\n{body}",
        body.len()
    );
    s.write_all(req.as_bytes()).await.unwrap();
    let mut raw = Vec::new();
    s.read_to_end(&mut raw).await.unwrap();
    let raw = String::from_utf8_lossy(&raw).into_owned();
    let (head, body) = raw.split_once("\r\n\r\n").unwrap();
    let status = head.split(' ').nth(1).unwrap().parse().unwrap();
    Reply { status, head: head.to_owned(), body: body.to_owned() }
}

const JSON: &str = "Content-Type: application/json\r\n";

async fn sign_in(addr: &str) -> String {
    let r = request(addr, "POST", "/portal/login", JSON, r#"{"account":"admin","password":"admin"}"#).await;
    assert_eq!(r.status, 200, "{}", r.body);
    r.session()
}

#[tokio::test]
async fn signing_in_opens_a_session_and_signing_out_ends_it() {
    let addr = front("session").await;
    let r = request(&addr, "GET", "/portal/session", "", "").await;
    assert_eq!(r.status, 401);

    let r = request(&addr, "POST", "/portal/login", JSON, r#"{"account":"admin","password":"admin"}"#).await;
    assert_eq!(r.status, 200);
    let cookie = r.header("set-cookie").unwrap().to_owned();
    assert!(cookie.contains("HttpOnly") && cookie.contains("SameSite=Strict"), "{cookie}");
    assert_eq!(r.header("cache-control"), Some("no-store"));
    let session = r.session();

    let r = request(&addr, "GET", "/portal/session", &format!("Cookie: {session}\r\n"), "").await;
    assert_eq!(r.status, 200);
    assert!(r.body.contains(r#""account":"admin""#), "{}", r.body);

    let r = request(&addr, "POST", "/portal/logout", &format!("Cookie: {session}\r\n"), "").await;
    assert_eq!(r.status, 200);
    let r = request(&addr, "GET", "/portal/session", &format!("Cookie: {session}\r\n"), "").await;
    assert_eq!(r.status, 401);
}

#[tokio::test]
async fn a_wrong_password_is_refused_without_saying_why() {
    let addr = front("wrong").await;
    for body in [r#"{"account":"admin","password":"nope"}"#, r#"{"account":"-x","password":"admin"}"#] {
        let r = request(&addr, "POST", "/portal/login", JSON, body).await;
        assert_eq!(r.status, 401);
        assert!(r.body.contains("auth.invalid"), "{}", r.body);
        assert!(r.header("set-cookie").is_none());
    }
}

#[tokio::test]
async fn a_sign_in_must_be_json_from_this_origin() {
    let addr = front("csrf").await;
    let form = "Content-Type: application/x-www-form-urlencoded\r\n";
    let r = request(&addr, "POST", "/portal/login", form, "account=admin&password=admin").await;
    assert_eq!(r.status, 415);
    let other = format!("{JSON}Origin: http://evil.example\r\n");
    let r = request(&addr, "POST", "/portal/login", &other, r#"{"account":"admin","password":"admin"}"#).await;
    assert_eq!(r.status, 403);
}

#[tokio::test]
async fn another_host_name_is_turned_away() {
    let addr = front("host").await;
    let mut s = TcpStream::connect(&addr).await.unwrap();
    s.write_all(b"GET / HTTP/1.1\r\nHost: evil.example\r\nConnection: close\r\n\r\n").await.unwrap();
    let mut raw = String::new();
    s.read_to_string(&mut raw).await.unwrap();
    assert!(raw.starts_with("HTTP/1.1 421"), "{raw}");

    let mut s = TcpStream::connect(&addr).await.unwrap();
    s.write_all(b"GET / HTTP/1.1\r\nHost: device.lan:9080\r\nConnection: close\r\n\r\n").await.unwrap();
    let mut raw = String::new();
    s.read_to_string(&mut raw).await.unwrap();
    assert!(raw.starts_with("HTTP/1.1 200"), "{raw}");
}

#[tokio::test]
async fn the_pages_are_served_to_anybody_and_route_in_the_site() {
    let addr = front("pages").await;
    let r = request(&addr, "GET", "/", "", "").await;
    assert_eq!((r.status, r.body.as_str()), (200, "the site"));
    assert!(r.header("content-security-policy").unwrap().contains("frame-ancestors 'none'"));
    let r = request(&addr, "GET", "/services", "", "").await;
    assert_eq!((r.status, r.body.as_str()), (200, "the site"));
    let r = request(&addr, "GET", "/assets/app-1234.js", "", "").await;
    assert_eq!((r.status, r.body.as_str()), (200, "code"));
    assert!(r.header("cache-control").unwrap().contains("immutable"));
    let r = request(&addr, "GET", "/assets/missing.js", "", "").await;
    assert_eq!(r.status, 404);
    let r = request(&addr, "GET", "/../secret", "", "").await;
    assert_ne!(r.body, "not a page");
    assert_eq!(relative("/a/../../secret"), None);
}

#[tokio::test]
async fn the_channel_is_reached_only_when_signed_in_and_never_sees_the_session() {
    let addr = front("v1").await;
    let r = request(&addr, "POST", "/v1/query", JSON, "{}").await;
    assert_eq!(r.status, 401);

    let session = sign_in(&addr).await;
    let cookies = format!("{JSON}Cookie: {session}; other=1\r\n");
    let r = request(&addr, "POST", "/v1/query", &cookies, "{}").await;
    assert_eq!(r.status, 200);
    assert_eq!(r.body, "POST /v1/query HTTP/1.1 cookie=other=1");

    for (method, path) in [("GET", "/v1/query"), ("POST", "/v1/a/b"), ("DELETE", "/v1/query")] {
        let r = request(&addr, method, path, &cookies, "").await;
        assert_eq!(r.status, 403, "{method} {path}");
    }
}
