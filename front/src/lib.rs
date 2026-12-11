//! The front of Bezel. One listener, three kinds of path:
//!
//! - `/portal/...` is signing in and out, and the session's own record ([`portal`]).
//! - `/v1/...` is the browser projection of the Core's interface surface, for a person signed in: a control
//!   request (`POST /v1/<operation>`) or one of the two WebSockets (`/v1/events`, `/v1/streams/...`),
//!   forwarded unchanged to the channel's local socket and closed when the session ends. Nothing else under
//!   `/v1` reaches the Core. The Host and Origin headers travel as they came.
//! - anything else is the page: files from the pages directory (the built React site), or, in development,
//!   an upstream server forwarded to the same way. Pages hold no data, so they are served to anybody: the
//!   sign-in page is one of them. A path that names no file is the site's `index.html`, which routes it.
//!
//! Every path is answered only under the host names the front serves (loopback, and those it is given), so
//! a page of another site whose name was made to resolve here is turned away.

pub mod portal;

use std::convert::Infallible;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;

use bytes::Bytes;
use http_body_util::{BodyExt, Full, Limited, combinators::BoxBody};
use hyper::body::Incoming;
use hyper::header::{
    CACHE_CONTROL, CONNECTION, CONTENT_TYPE, COOKIE, HOST, HeaderName, HeaderValue, ORIGIN, SET_COOKIE, UPGRADE,
};
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::{TcpListener, TcpStream, UnixStream};
use tokio::sync::watch;

use portal::{COOKIE as SESSION_COOKIE, Portal, Session, Verdict};

pub type Body = BoxBody<Bytes, hyper::Error>;

/// The largest control request forwarded; the Core's own limit is below it.
const CONTROL_LIMIT: usize = 4 << 20;
/// The largest sign-in request.
const LOGIN_LIMIT: usize = 8 << 10;
/// What a page may load and where it may be shown: only from here, and never inside another site's frame.
const CSP: &str = "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

/// Where the pages come from.
#[derive(Debug, Clone)]
pub enum Pages {
    /// A directory holding the built site.
    Dir(PathBuf),
    /// A server to forward to, `host:port` (development).
    Upstream(String),
}

pub struct Config {
    /// The http+ws channel's local socket, as the Core hands it in `YOKE_SOCKET`.
    pub channel: PathBuf,
    pub pages: Pages,
    pub portal: Portal,
}

/// Serves until the listener fails. Each connection is served on its own task.
pub async fn serve(listener: TcpListener, cfg: Config) -> std::io::Result<()> {
    let cfg = Arc::new(cfg);
    loop {
        let (stream, _) = listener.accept().await?;
        let cfg = cfg.clone();
        tokio::spawn(async move {
            let service = service_fn(move |req| route(req, cfg.clone()));
            let _ = http1::Builder::new()
                .serve_connection(TokioIo::new(stream), service)
                .with_upgrades()
                .await;
        });
    }
}

async fn route(req: Request<Incoming>, cfg: Arc<Config>) -> Result<Response<Body>, Infallible> {
    let path = req.uri().path().to_owned();
    let host = req.headers().get(HOST).and_then(|v| v.to_str().ok()).unwrap_or("");
    if !cfg.portal.serves_host(host) {
        return Ok(refusal(StatusCode::MISDIRECTED_REQUEST, "portal.host", "Bezel is not served under this name"));
    }
    let mut res = if path.starts_with("/portal/") {
        let mut res = portal_route(req, &cfg.portal).await;
        res.headers_mut().insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
        res
    } else if path == "/v1" || path.starts_with("/v1/") {
        v1(req, &cfg).await
    } else {
        match &cfg.pages {
            Pages::Dir(dir) => page(dir, &path).await,
            Pages::Upstream(addr) => match TcpStream::connect(addr).await {
                Ok(io) => forward(io, req.map(BodyExt::boxed), None).await,
                Err(err) => text(StatusCode::BAD_GATEWAY, format!("the upstream {addr} cannot be reached: {err}")),
            },
        }
    };
    if res.status() != StatusCode::SWITCHING_PROTOCOLS {
        let h = res.headers_mut();
        h.insert(HeaderName::from_static("x-content-type-options"), HeaderValue::from_static("nosniff"));
        h.insert(HeaderName::from_static("referrer-policy"), HeaderValue::from_static("same-origin"));
        if !matches!(cfg.pages, Pages::Upstream(_)) {
            h.insert(HeaderName::from_static("content-security-policy"), HeaderValue::from_static(CSP));
        }
    }
    Ok(res)
}

/// `/v1`: a person signed in, a request of the two shapes the browser projection has, forwarded to the
/// channel.
async fn v1(req: Request<Incoming>, cfg: &Config) -> Response<Body> {
    if !same_origin(&req) {
        return refusal(StatusCode::FORBIDDEN, "portal.origin", "the request comes from another origin");
    }
    let Some((_, session)) = session_of(&req, &cfg.portal) else {
        return refusal(StatusCode::UNAUTHORIZED, "auth.required", "sign in first");
    };
    let rest = req.uri().path().trim_start_matches("/v1/").to_owned();
    let control = req.method() == Method::POST && !is_upgrade(&req) && !rest.is_empty() && !rest.contains('/');
    let socket = req.method() == Method::GET
        && is_upgrade(&req)
        && (rest == "events" || rest.strip_prefix("streams/").is_some_and(|s| !s.is_empty()));
    if !control && !socket {
        return refusal(StatusCode::FORBIDDEN, "portal.refused", "the front forwards POST /v1/<operation> and the WebSockets /v1/events and /v1/streams/...");
    }
    let (mut parts, body) = req.into_parts();
    strip_session_cookie(&mut parts.headers);
    let body = if control {
        let bytes = match Limited::new(body, CONTROL_LIMIT).collect().await {
            Ok(b) => b.to_bytes(),
            Err(_) => return refusal(StatusCode::PAYLOAD_TOO_LARGE, "operation.malformed", "the request is too large or was cut"),
        };
        // What changes the host is recorded with the person who asked: the Core sees only the front.
        if rest == "command" || rest == "reclaim" {
            eprintln!("bezel-front: audit {} {rest} {}", session.account, String::from_utf8_lossy(&bytes[..bytes.len().min(512)]));
        }
        full(bytes.to_vec())
    } else {
        body.boxed()
    };
    let req = Request::from_parts(parts, body);
    match UnixStream::connect(&cfg.channel).await {
        Ok(io) => forward(io, req, Some(session.ended())).await,
        Err(err) => text(StatusCode::BAD_GATEWAY, format!("the channel {} cannot be reached: {err}", cfg.channel.display())),
    }
}

/// `/portal/login`, `/portal/logout`, `/portal/session`.
async fn portal_route(req: Request<Incoming>, portal: &Portal) -> Response<Body> {
    if !same_origin(&req) {
        return refusal(StatusCode::FORBIDDEN, "portal.origin", "the request comes from another origin");
    }
    match (req.method().clone(), req.uri().path()) {
        (Method::GET, "/portal/session") => match session_of(&req, portal) {
            Some((_, s)) => json(StatusCode::OK, &s.to_json()),
            None => refusal(StatusCode::UNAUTHORIZED, "auth.required", "no session"),
        },
        (Method::POST, "/portal/logout") => {
            if let Some((token, s)) = session_of(&req, portal) {
                portal.close(&token);
                eprintln!("bezel-front: {} signed out", s.account);
            }
            let mut res = json(StatusCode::OK, &serde_json::json!({}));
            res.headers_mut().insert(SET_COOKIE, session_cookie("", Some(0)));
            res
        }
        (Method::POST, "/portal/login") => login(req, portal).await,
        _ => refusal(StatusCode::NOT_FOUND, "portal.unknown", "no such path"),
    }
}

async fn login(req: Request<Incoming>, portal: &Portal) -> Response<Body> {
    #[derive(serde::Deserialize)]
    struct Login {
        account: String,
        password: String,
    }
    // A sign-in is JSON, which a form of another site cannot send without the browser asking first.
    let is_json = req
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.split(';').next().unwrap_or("").trim().eq_ignore_ascii_case("application/json"));
    if !is_json {
        return refusal(StatusCode::UNSUPPORTED_MEDIA_TYPE, "auth.malformed", "a sign-in is application/json");
    }
    let bytes = match Limited::new(req.into_body(), LOGIN_LIMIT).collect().await {
        Ok(b) => b.to_bytes(),
        Err(_) => return refusal(StatusCode::PAYLOAD_TOO_LARGE, "auth.malformed", "the request is too large"),
    };
    let Ok(Login { account, password }) = serde_json::from_slice::<Login>(&bytes) else {
        return refusal(StatusCode::BAD_REQUEST, "auth.malformed", "expected {\"account\": ..., \"password\": ...}");
    };
    let invalid = || refusal(StatusCode::UNAUTHORIZED, "auth.invalid", "the user name or the password is not accepted");
    // One sign-in at a time, held through a refusal's delay too.
    let Some(turn) = portal.turn().await else {
        return refusal(StatusCode::TOO_MANY_REQUESTS, "portal.busy", "too many sign-ins at once; try again shortly");
    };
    if !portal::valid_account(&account) || password.is_empty() || password.contains('\0') {
        tokio::time::sleep(portal::REFUSAL_DELAY).await;
        return invalid();
    }
    match portal.authenticate(&account, &password).await {
        Verdict::Accepted => {}
        Verdict::Refused => {
            eprintln!("bezel-front: audit sign-in refused for {account}");
            tokio::time::sleep(portal::REFUSAL_DELAY).await;
            return invalid();
        }
        // Why is the operator's to read; the person is told only that signing in cannot be done now.
        Verdict::Unavailable => {
            eprintln!("bezel-front: the authentication service could not be asked (account {account})");
            return refusal(StatusCode::SERVICE_UNAVAILABLE, "auth.unavailable", "this device cannot check sign-ins right now");
        }
    }
    drop(turn);
    let (token, session) = portal.open(&account);
    eprintln!("bezel-front: {account} signed in");
    let mut res = json(StatusCode::OK, &session.to_json());
    res.headers_mut().insert(SET_COOKIE, session_cookie(&token, None));
    res
}

fn session_cookie(value: &str, max_age: Option<u64>) -> HeaderValue {
    let age = max_age.map(|a| format!("; Max-Age={a}")).unwrap_or_default();
    HeaderValue::from_str(&format!("{SESSION_COOKIE}={value}; Path=/; HttpOnly; SameSite=Strict{age}"))
        .expect("a cookie made of base64url is a header value")
}

/// The session the request's cookie names, with its token.
fn session_of<B>(req: &Request<B>, portal: &Portal) -> Option<(String, Arc<Session>)> {
    let token = cookies(req.headers()).find(|(k, _)| *k == SESSION_COOKIE).map(|(_, v)| v.to_owned())?;
    let session = portal.session(&token)?;
    Some((token, session))
}

fn cookies(headers: &hyper::HeaderMap) -> impl Iterator<Item = (&str, &str)> {
    headers
        .get_all(COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|c| c.trim().split_once('='))
}

/// The Core has no use for the front's cookie, so it does not see it.
fn strip_session_cookie(headers: &mut hyper::HeaderMap) {
    let rest: Vec<String> = cookies(headers).filter(|(k, _)| *k != SESSION_COOKIE).map(|(k, v)| format!("{k}={v}")).collect();
    headers.remove(COOKIE);
    if !rest.is_empty() {
        if let Ok(v) = HeaderValue::from_str(&rest.join("; ")) {
            headers.insert(COOKIE, v);
        }
    }
}

/// A request with an `Origin` comes from this host's own pages: what a browser sends cross-site is refused
/// here, beside the cookie's `SameSite=Strict`.
fn same_origin<B>(req: &Request<B>) -> bool {
    let Some(origin) = req.headers().get(ORIGIN).and_then(|v| v.to_str().ok()) else {
        return true;
    };
    let host = req.headers().get(HOST).and_then(|v| v.to_str().ok()).unwrap_or("");
    origin.split_once("://").is_some_and(|(_, h)| h == host)
}

/// Forwards one request on a fresh connection, and a WebSocket upgrade with it: once both sides have
/// switched protocols, the two connections are joined byte for byte until either closes.
///
/// With `ended`, a joined connection is closed when it changes: the session that opened it has ended.
pub async fn forward<S>(io: S, mut req: Request<Body>, ended: Option<watch::Receiver<bool>>) -> Response<Body>
where
    S: AsyncRead + AsyncWrite + Send + Unpin + 'static,
{
    let (mut sender, conn) = match hyper::client::conn::http1::handshake(TokioIo::new(io)).await {
        Ok(pair) => pair,
        Err(err) => return text(StatusCode::BAD_GATEWAY, format!("handshake: {err}")),
    };
    tokio::spawn(conn.with_upgrades());

    let upgrading = is_upgrade(&req);
    let client_side = upgrading.then(|| hyper::upgrade::on(&mut req));
    let mut res = match sender.send_request(req).await {
        Ok(res) => res,
        Err(err) => return text(StatusCode::BAD_GATEWAY, format!("forward: {err}")),
    };
    if let (Some(client_side), StatusCode::SWITCHING_PROTOCOLS) = (client_side, res.status()) {
        let server_side = hyper::upgrade::on(&mut res);
        tokio::spawn(async move {
            if let (Ok(c), Ok(s)) = (client_side.await, server_side.await) {
                let (mut c, mut s) = (TokioIo::new(c), TokioIo::new(s));
                let join = tokio::io::copy_bidirectional(&mut c, &mut s);
                match ended {
                    Some(mut ended) => {
                        tokio::select! {
                            _ = join => {}
                            _ = ended.wait_for(|e| *e) => {}
                        }
                    }
                    None => {
                        let _ = join.await;
                    }
                }
            }
        });
        let (parts, _) = res.into_parts();
        return Response::from_parts(parts, empty());
    }
    res.map(|b| b.boxed())
}

fn is_upgrade<B>(req: &Request<B>) -> bool {
    let has = |h, token: &str| {
        req.headers()
            .get_all(h)
            .iter()
            .filter_map(|v| v.to_str().ok())
            .any(|v| v.split(',').any(|t| t.trim().eq_ignore_ascii_case(token)))
    };
    has(CONNECTION, "upgrade") && req.headers().contains_key(UPGRADE)
}

/// A file of the site, or its `index.html` for a path that names no file (the site routes it). A path that
/// looks like a file (it has an extension) and is missing is 404, so a missing script is not answered with
/// a page.
async fn page(dir: &Path, path: &str) -> Response<Body> {
    let Some(rel) = relative(path) else {
        return text(StatusCode::BAD_REQUEST, "bad path".into());
    };
    if !rel.as_os_str().is_empty() {
        let file = dir.join(&rel);
        if let Ok(bytes) = tokio::fs::read(&file).await {
            let mut res = file_response(StatusCode::OK, &file, bytes);
            // The build names its assets by their content: they never change under one name.
            if rel.starts_with("assets") {
                res.headers_mut().insert(CACHE_CONTROL, HeaderValue::from_static("public, max-age=31536000, immutable"));
            }
            return res;
        }
        if rel.extension().is_some() {
            return text(StatusCode::NOT_FOUND, "not found".into());
        }
    }
    let index = dir.join("index.html");
    match tokio::fs::read(&index).await {
        Ok(bytes) => {
            let mut res = file_response(StatusCode::OK, &index, bytes);
            res.headers_mut().insert(CACHE_CONTROL, HeaderValue::from_static("no-cache"));
            res
        }
        Err(_) => text(StatusCode::NOT_FOUND, "the pages are not installed".into()),
    }
}

/// The URL path as a relative path inside the site, or `None` when it would leave it.
pub fn relative(path: &str) -> Option<PathBuf> {
    let p = PathBuf::from(path.trim_start_matches('/'));
    p.components().all(|c| matches!(c, Component::Normal(_))).then_some(p)
}

pub fn content_type(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json",
        "txt" => "text/plain; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "map" => "application/json",
        _ => "application/octet-stream",
    }
}

fn file_response(status: StatusCode, file: &Path, bytes: Vec<u8>) -> Response<Body> {
    let mut res = Response::new(full(bytes));
    *res.status_mut() = status;
    res.headers_mut().insert(CONTENT_TYPE, HeaderValue::from_static(content_type(file)));
    res
}

fn text(status: StatusCode, msg: String) -> Response<Body> {
    let mut res = Response::new(full(msg.into_bytes()));
    *res.status_mut() = status;
    res.headers_mut().insert(CONTENT_TYPE, HeaderValue::from_static("text/plain; charset=utf-8"));
    res
}

fn json(status: StatusCode, value: &serde_json::Value) -> Response<Body> {
    let mut res = Response::new(full(value.to_string().into_bytes()));
    *res.status_mut() = status;
    res.headers_mut().insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    res
}

/// A refusal in the Core's own shape, `{code, message}`, so the pages read both alike.
fn refusal(status: StatusCode, code: &str, message: &str) -> Response<Body> {
    json(status, &serde_json::json!({ "code": code, "message": message }))
}

fn full(bytes: Vec<u8>) -> Body {
    Full::new(Bytes::from(bytes)).map_err(|never| match never {}).boxed()
}

fn empty() -> Body {
    full(Vec::new())
}
