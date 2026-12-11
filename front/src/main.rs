//! `bezel-front [--listen ADDR] [--host NAME]... [--pages DIR | --upstream HOST:PORT]
//!              [--auth PROGRAM] [--auth-stacks DIR] [--session-hours N]`
//!
//! Run by the Core as the managed interface of the channel `web`: the channel's socket arrives in
//! `YOKE_SOCKET`. The pages default to `../web` beside the executable, where the package carries them.
//!
//! - `--listen` is where browsers reach the front; loopback by default, so a device is administered from
//!   itself until it is given an address on purpose.
//! - `--host` names a host name the front answers under, beside loopback; any other is refused.
//! - `--upstream` forwards the pages to a development server instead of reading them from disk.
//! - `--auth` names the `yoke-auth` to run when it is not beside the Core that launched the front.
//! - `--auth-stacks` reads PAM stacks from a directory instead of `/etc/pam.d`: development only.

use std::path::PathBuf;
use std::time::Duration;

use bezel_front::portal::{Portal, Verdict};
use bezel_front::{Config, Pages, serve};

#[tokio::main]
async fn main() {
    let mut listen = "127.0.0.1:9080".to_string();
    let mut hosts = Vec::new();
    let mut pages = None;
    let mut program = None;
    let mut stacks = None;
    let mut hours = 12u64;
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        let mut value = || args.next().unwrap_or_else(|| fail(&format!("{arg} needs a value")));
        match arg.as_str() {
            "--listen" => listen = value(),
            "--host" => hosts.push(value()),
            "--pages" => pages = Some(Pages::Dir(value().into())),
            "--upstream" => pages = Some(Pages::Upstream(value())),
            "--auth" => program = Some(PathBuf::from(value())),
            "--auth-stacks" => stacks = Some(PathBuf::from(value())),
            "--session-hours" => {
                hours = value().parse().ok().filter(|h| *h > 0).unwrap_or_else(|| fail("--session-hours takes a whole number above 0"))
            }
            "--help" | "-h" => {
                println!("bezel-front [--listen ADDR] [--host NAME]... [--pages DIR | --upstream HOST:PORT] [--auth PROGRAM] [--auth-stacks DIR] [--session-hours N]");
                return;
            }
            other => fail(&format!("unknown argument {other}")),
        }
    }
    let channel = std::env::var("YOKE_SOCKET")
        .map(PathBuf::from)
        .unwrap_or_else(|_| fail("YOKE_SOCKET is not set: the front runs as the managed interface of a Yoke channel"));
    let pages = pages.unwrap_or_else(|| {
        let exe = std::env::current_exe().unwrap_or_default();
        Pages::Dir(exe.parent().map(|d| d.join("../web")).unwrap_or_default())
    });

    let stacks = stacks.map(|s| s.canonicalize().unwrap_or_else(|e| fail(&format!("{}: {e}", s.display()))));
    let portal = Portal::new(program, stacks, Duration::from_secs(3600 * hours), hosts);
    eprintln!("bezel-front: {}", portal.describe());
    if portal.probe().await != Verdict::Accepted {
        eprintln!("bezel-front: the authentication service cannot be asked: nobody will be able to sign in");
    }
    let listener = tokio::net::TcpListener::bind(&listen)
        .await
        .unwrap_or_else(|e| fail(&format!("{listen} cannot be bound: {e}")));
    eprintln!("bezel-front: http://{listen} (channel {}, pages {pages:?})", channel.display());
    let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        .expect("the front listens for SIGTERM");
    tokio::select! {
        res = serve(listener, Config { channel, pages, portal }) => if let Err(e) = res { fail(&e.to_string()) },
        _ = term.recv() => {}
        _ = tokio::signal::ctrl_c() => {}
    }
}

fn fail(msg: &str) -> ! {
    eprintln!("bezel-front: {msg}");
    std::process::exit(2);
}
