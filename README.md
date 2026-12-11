# Bezel

A console to administer a Linux system from the browser, built for embedded and industrial devices: Yocto
images, machines with no screen. Bezel is an application on [Yoke](https://yoke-project.dev): each area of the
console (host, services, logs, storage, network, accounts) is served by one of Yoke's published Plugins, and
Bezel adds the interface on top.

**Status: early.** The repository holds the Yoke project with its Plugins; the interface is not written yet.

## Layout

| Path | What it is |
| --- | --- |
| `app/yoke.yaml` | the application's descriptor, the one description of Bezel, written with `yoke-compose` |
| `app/plugins.yaml` | each Plugin taken: its repository, tag, commit and digest |
| `app/manifests/` | each Plugin's Manifest, as its release ships it |
| `app/components/` | the Plugins' executables, built from their tags; not committed |
| `scripts/` | building the Plugins, the package and the service form |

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

Needs Yoke 0.17 or later (`yoke`, `yoke-compose`) and a Rust toolchain for the Plugins.

```sh
scripts/plugins.sh    # build the Plugins missing from app/components/, from their recorded tags
scripts/package.sh    # the application form: out/dev.bezel-project.bezel-<version>.yoke
scripts/service.sh    # the service form: out/service/, the files a device installs under /
```

Bezel ships in both of Yoke's forms, from the same description:

- **as an application**, a package an account installs with `yoke app install` and runs as an instance:
  for a workstation or a laboratory host;
- **as a service**, the Plugins' files and a composition under `/etc/yoke`, started by the init system at
  boot: for a device.

Run as an application under an ordinary account, what changes the system (restarting, setting the hostname,
adding users and keys, mounting) is limited by what that account may do; reading works. The service form is
where Bezel administers a device.
