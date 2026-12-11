//! The portal: who may sign in, and the sessions of those who did.
//!
//! - **Signing in is the host's.** The account and the secret go to `yoke-auth`, Yoke's own program, which
//!   asks PAM under the service name `yoke` and answers with its exit status. Nothing about a person is
//!   kept here: no password, no hash, no list of users.
//! - **There is one role.** Whoever the host lets in may do everything the channel allows; who that is,
//!   is the host's PAM stack `yoke` to say.
//! - **A session is 32 random bytes, held in memory**, carried in a cookie the page cannot read
//!   (`bezel-session`), valid for a fixed time and gone with the process. Only the token's digest is kept.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt;
use tokio::process::Command;
use tokio::sync::watch;

/// How long `yoke-auth` may take before it is killed.
const AUTH_TIMEOUT: Duration = Duration::from_secs(30);
/// How long a refused sign-in waits before it is answered.
pub const REFUSAL_DELAY: Duration = Duration::from_secs(1);
/// The cookie a browser carries its session in.
pub const COOKIE: &str = "bezel-session";
/// How long a sign-in waits for its turn before it is told the portal is busy.
const TURN_WAIT: Duration = Duration::from_secs(10);
/// The most sessions held at once; opening one more ends the one closest to its expiry.
pub const MAX_SESSIONS: usize = 256;
/// The names the front always answers under: this host's loopback.
const LOOPBACK: [&str; 3] = ["127.0.0.1", "localhost", "[::1]"];

/// What `yoke-auth` answered.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    Accepted,
    Refused,
    /// The service could not be asked (exit 2, a timeout, or the program missing).
    Unavailable,
}

/// A person signed in.
#[derive(Debug)]
pub struct Session {
    pub account: String,
    /// Seconds since the epoch.
    pub expires: u64,
    /// Becomes `true` when the session ends: every connection it holds open is closed then.
    ended: watch::Sender<bool>,
    /// The order sessions were opened in, which decides between two of the same expiry.
    serial: u64,
}

impl Session {
    /// A receiver that changes when the session ends.
    pub fn ended(&self) -> watch::Receiver<bool> {
        self.ended.subscribe()
    }

    pub fn to_json(&self) -> serde_json::Value {
        serde_json::json!({ "account": self.account, "expires": self.expires })
    }
}

pub struct Portal {
    program: PathBuf,
    stacks: Option<PathBuf>,
    life: Duration,
    hosts: Vec<String>,
    opened: AtomicU64,
    sessions: Mutex<HashMap<[u8; 32], Arc<Session>>>,
    /// One sign-in is asked of the host at a time, refusals' delay included: guessing a password costs a
    /// second a guess however many are sent at once.
    turn: tokio::sync::Semaphore,
}

impl Portal {
    /// `program` is `yoke-auth` (by default the one beside the Core that launched the front, then
    /// `/usr/bin/yoke-auth`); `stacks` a directory of PAM stacks read in place of `/etc/pam.d`, for
    /// development; `hosts` the names answered under beside loopback.
    pub fn new(program: Option<PathBuf>, stacks: Option<PathBuf>, life: Duration, hosts: Vec<String>) -> Portal {
        let mut names: Vec<String> = LOOPBACK.iter().map(|h| h.to_string()).collect();
        names.extend(hosts.into_iter().map(|h| h.to_ascii_lowercase()));
        Portal {
            program: program.unwrap_or_else(default_program),
            stacks,
            life,
            hosts: names,
            opened: AtomicU64::new(0),
            sessions: Mutex::new(HashMap::new()),
            turn: tokio::sync::Semaphore::new(1),
        }
    }

    /// One line for the log: where sign-in is asked, and how.
    pub fn describe(&self) -> String {
        let stacks = match &self.stacks {
            Some(s) => format!("stacks {} (development)", s.display()),
            None => "the host's /etc/pam.d/yoke".into(),
        };
        format!("sign-in by {} ({stacks}), host names {}", self.program.display(), self.hosts.join(" "))
    }

    /// Whether a request's `Host` header names this front.
    pub fn serves_host(&self, host: &str) -> bool {
        let name = host_name(host).to_ascii_lowercase();
        self.hosts.iter().any(|h| *h == name)
    }

    /// The turn to ask the host, held until the answer is given; `None` when the wait is too long.
    pub async fn turn(&self) -> Option<tokio::sync::SemaphorePermit<'_>> {
        tokio::time::timeout(TURN_WAIT, self.turn.acquire()).await.ok()?.ok()
    }

    /// `yoke-auth --probe`: whether the service can be asked at all.
    pub async fn probe(&self) -> Verdict {
        let mut cmd = self.command();
        cmd.arg("--probe").stdin(std::process::Stdio::null());
        match tokio::time::timeout(AUTH_TIMEOUT, cmd.status()).await {
            Ok(Ok(s)) if s.code() == Some(0) => Verdict::Accepted,
            _ => Verdict::Unavailable,
        }
    }

    fn command(&self) -> Command {
        let mut cmd = Command::new(&self.program);
        cmd.env_clear().stdout(std::process::Stdio::null()).kill_on_drop(true);
        if let Some(stacks) = &self.stacks {
            // A development stack may name a script beside it as `./...`.
            cmd.env("YOKE_AUTH_STACKS", stacks).current_dir(stacks);
        }
        cmd
    }

    /// Asks the host whether `secret` is `account`'s: the account, a zero byte and the secret on standard
    /// input, nothing on the command line or in the environment.
    pub async fn authenticate(&self, account: &str, secret: &str) -> Verdict {
        let mut cmd = self.command();
        cmd.stdin(std::process::Stdio::piped());
        let Ok(mut child) = cmd.spawn() else {
            return Verdict::Unavailable;
        };
        if let Some(mut stdin) = child.stdin.take() {
            let mut input = Vec::with_capacity(account.len() + secret.len() + 1);
            input.extend_from_slice(account.as_bytes());
            input.push(0);
            input.extend_from_slice(secret.as_bytes());
            let _ = stdin.write_all(&input).await;
            drop(stdin);
        }
        match tokio::time::timeout(AUTH_TIMEOUT, child.wait()).await {
            Ok(Ok(s)) => match s.code() {
                Some(0) => Verdict::Accepted,
                Some(1) => Verdict::Refused,
                _ => Verdict::Unavailable,
            },
            _ => Verdict::Unavailable,
        }
    }

    /// Opens a session; the token is returned once and only its digest is kept.
    pub fn open(&self, account: &str) -> (String, Arc<Session>) {
        let token = random_token();
        let expires = now() + self.life.as_secs();
        let (ended, _) = watch::channel(false);
        let serial = self.opened.fetch_add(1, Ordering::Relaxed);
        let session = Arc::new(Session { account: account.to_owned(), expires, ended, serial });
        {
            let mut sessions = self.sessions.lock().unwrap();
            let t = now();
            sessions.retain(|_, s| {
                let live = s.expires > t;
                if !live {
                    let _ = s.ended.send(true);
                }
                live
            });
            while sessions.len() >= MAX_SESSIONS {
                let Some(oldest) = sessions.iter().min_by_key(|(_, s)| (s.expires, s.serial)).map(|(k, _)| *k) else { break };
                if let Some(s) = sessions.remove(&oldest) {
                    let _ = s.ended.send(true);
                }
            }
            sessions.insert(digest(&token), session.clone());
        }
        // The session ends at its expiry even if nobody asks for it again, closing what it holds open.
        let life = self.life;
        let s = session.clone();
        tokio::spawn(async move {
            tokio::time::sleep(life).await;
            let _ = s.ended.send(true);
        });
        (token, session)
    }

    /// The session a token stands for, while it stands.
    pub fn session(&self, token: &str) -> Option<Arc<Session>> {
        let key = digest(token);
        let mut sessions = self.sessions.lock().unwrap();
        let s = sessions.get(&key)?.clone();
        if now() >= s.expires {
            sessions.remove(&key);
            let _ = s.ended.send(true);
            return None;
        }
        Some(s)
    }

    /// Ends the session a token stands for, and every connection it holds open.
    pub fn close(&self, token: &str) {
        if let Some(s) = self.sessions.lock().unwrap().remove(&digest(token)) {
            let _ = s.ended.send(true);
        }
    }
}

/// `yoke-auth` beside the Core that launched this process, as the Core finds its own; then the service
/// form's place.
fn default_program() -> PathBuf {
    let beside_parent = std::fs::read_link(format!("/proc/{}/exe", std::os::unix::process::parent_id()))
        .ok()
        .and_then(|exe| exe.parent().map(|d| d.join("yoke-auth")))
        .filter(|p| p.is_file());
    beside_parent.unwrap_or_else(|| PathBuf::from("/usr/bin/yoke-auth"))
}

/// The name in a `Host` header, without its port: `[::1]:9080` is `[::1]`, `localhost:9080` is `localhost`.
pub fn host_name(host: &str) -> &str {
    if host.starts_with('[') {
        return host.find(']').map_or(host, |i| &host[..=i]);
    }
    host.split(':').next().unwrap_or(host)
}

/// An account name the portal will pass on: what a host's account names are made of, and short.
pub fn valid_account(account: &str) -> bool {
    !account.is_empty()
        && account.len() <= 64
        && !account.starts_with('-')
        && account.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b'@'))
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn digest(token: &str) -> [u8; 32] {
    Sha256::digest(token.as_bytes()).into()
}

/// 32 bytes from the host's random source, as base64url without padding.
fn random_token() -> String {
    use std::io::Read;
    let mut raw = [0u8; 32];
    std::fs::File::open("/dev/urandom")
        .and_then(|mut f| f.read_exact(&mut raw))
        .expect("the host's random source can be read");
    base64url(&raw)
}

fn base64url(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = chunk.iter().enumerate().fold(0u32, |n, (i, b)| n | (u32::from(*b) << (16 - 8 * i)));
        for i in 0..=chunk.len() {
            out.push(ALPHABET[((n >> (18 - 6 * i)) & 63) as usize] as char);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64url_has_no_padding() {
        assert_eq!(base64url(b"f"), "Zg");
        assert_eq!(base64url(b"fo"), "Zm8");
        assert_eq!(base64url(b"foo"), "Zm9v");
        assert_eq!(base64url(&[0xfb, 0xff]), "-_8");
        assert_eq!(random_token().len(), 43);
    }

    #[test]
    fn host_names_lose_their_port() {
        assert_eq!(host_name("127.0.0.1:9080"), "127.0.0.1");
        assert_eq!(host_name("localhost"), "localhost");
        assert_eq!(host_name("[::1]:9080"), "[::1]");
        assert_eq!(host_name("evil.example:9080"), "evil.example");
    }

    #[test]
    fn account_names() {
        assert!(valid_account("admin"));
        assert!(valid_account("mario.rossi"));
        assert!(!valid_account(""));
        assert!(!valid_account("-Gn"));
        assert!(!valid_account("a:b"));
        assert!(!valid_account("a\0b"));
        assert!(!valid_account(&"a".repeat(65)));
    }
}
