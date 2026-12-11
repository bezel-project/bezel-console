# Bezel Console

A console to administer a Linux system from the browser, built for embedded and industrial devices: Yocto
images, machines with no screen. Bezel Console is an application on [Yoke](https://yoke-project.dev): each
area of the console (host, services, logs, storage, network, accounts) is served by one of Yoke's published
Plugins, and Bezel Console adds the interface on top.

Bezel Console is part of [Bezel](https://bezel-project.dev), a suite of tools to manage and maintain a device;
[Bezel Setup](https://github.com/bezel-project/bezel-setup) configures a device at first boot.

**Status: early.** The repository holds the Yoke project with its Plugins, and the interface's first page:
signing in.

## Layout

| Path | What it is |
| --- | --- |
| `app/yoke.yaml` | the application's descriptor, the one description of Bezel, written with `yoke-compose` |
| `app/plugins.yaml` | each Plugin taken: its repository, tag, commit and digest |
| `app/manifests/` | each Plugin's Manifest, as its release ships it |
| `app/components/` | what is built: the Plugins' executables, the front, the site; not committed |
| `front/` | the front, in Rust: signs people in, serves the site, forwards the browser to the channel `web` |
| `web/` | the site, in React: static pages built with Vite |
| `dev/` | a PAM stack for development only (admin/admin) |
| `scripts/` | building the Plugins, the front and the site, the package and the service form |

## The Plugins

Taken from their releases with `yoke-compose add plugin <repository>@<tag>`, built from source at that tag.

| Unit | Plugin | Tag | Serves |
| --- | --- | --- | --- |
| `host` | `com.yoke.host` | v0.1.0 | hostname, time zone and NTP, restart and power off |
| `system-info` | `com.yoke.system-info` | v0.2.0 | the operating system, the kernel, uptime |
| `hw-monitor` | `com.yoke.hw-monitor` | v0.5.0 | CPU, memory and pressure |
| `sensors` | `com.yoke.sensors` | v0.1.0 | temperatures |
| `processes` | `com.yoke.processes` | v0.1.0 | the busiest processes |
| `services` | `com.yoke.services` | v0.3.0 | the systemd units |
| `logs` | `com.yoke.logs` | v0.2.0 | the journal, or the kernel ring and `/var/log` without one |
| `storage` | `com.yoke.storage` | v0.2.0 | drives, health and filesystems, through UDisks2 or the kernel |
| `network` | `com.yoke.network` | v0.5.0 | interfaces, addresses and radios |
| `accounts` | `com.yoke.accounts` | v0.2.0 | users, groups and their SSH keys |

## Building

Needs Yoke 0.17 or later (`yoke`, `yoke-compose`, `yoke-auth`), a Rust toolchain and Node.js.

```sh
scripts/plugins.sh    # build the Plugins missing from app/components/, from their recorded tags
scripts/front.sh      # build the front and the site into app/components/
scripts/package.sh    # the application form: out/dev.bezel-project.console-<version>.yoke
scripts/service.sh    # the service form: out/service/, the files a device installs under /
```

Bezel ships in both of Yoke's forms, from the same description:

- **as an application**, a package an account installs with `yoke app install` and runs as an instance:
  for a workstation or a laboratory host;
- **as a service**, the Plugins' files and a composition under `/etc/yoke`, started by the init system at
  boot: for a device.

Run as an application under an ordinary account, what changes the system (restarting, setting the hostname,
adding users and keys, mounting) is limited by what that account may do; reading works. The service form is
where Bezel administers a device. The service form does not carry the front yet: for now it holds the
Plugins alone.

## Signing in

The front listens on `127.0.0.1:9080` by default; `--listen` and `--host` open it to an address and a host
name on purpose. Signing in is the device's: the front hands the user name and the password to Yoke's
`yoke-auth`, which asks PAM under the service name `yoke` (`/etc/pam.d/yoke`). Nothing about a person is kept
by Bezel; a session is a random token held in memory, in a cookie the page cannot read, and ends after 12 hours
or with the front. Anyone the host lets in may administer the device.

To work on the site with hot reload:

```sh
scripts/front.sh      # once
scripts/dev.sh        # http://127.0.0.1:9081, admin/admin through dev/pam.d
```

An instance started by `yoke app run` has granted its Plugins nothing, so every question is withheld
(`scope.withheld`). `scripts/dev.sh` grants them everything their Manifests declare; for an instance started
by hand, `scripts/grant.sh <instance>` does the same.
