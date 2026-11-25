# Personal cloud Muse

English | [中文](README.zh.md)

Give one person a Muse Web host of their own on the cloud server, reached at `https://muse.aigc-pipeline.cn/me/`. A Muse host acts as one Muse account and treats every browser request as its owner, so people never share a host: each person gets a system user, a private directory, a profile and a loopback host that runs Central's live release with that person's own Muse sign-in. The owner's Muse stays Central at `/central/`.

## What the kit installs

| Item | Purpose |
|---|---|
| `muse-person@<handle>.service` | The person's host on `127.0.0.1:<port>` as `muse-p-<handle>` (uid 61000–61999), capped at 2.5 GB of memory and two cores, ended first under memory pressure, and allowed to bind only its own port. Only the person's directory, the release, the runtime and the two overlays are visible under `/opt`, `/srv` and `/var/lib`; other users' processes, service configuration, the system bus and logs are hidden. |
| `muse-person-fence.service` | Loads `/etc/muse-person/fence.nft`: processes of person hosts reach the internet and `muse.aigc-pipeline.cn:443` only, never a loopback service, private network or tailnet address. Person hosts require it. |
| `person.patch.yml` | Applied after Central's `cloud.patch.yml`: turns off the Feishu channel and Central's Feishu chat mapping. A generated `/opt/muse/person/people/<handle>.patch.yml` sets the loopback port. |
| `muse-person-web.service` | The `/me/` front door: [`central-web.mjs`](../../services/muse-accounts/central-web.mjs) in person mode on `127.0.0.1:19596`. It locks each host to the first signed-in account that matches the person's claim and records the lock in `/var/lib/muse-person-web/bindings.json`. |
| `muse-person-backend-cookie.{service,timer}` | Refreshes each host's private browser cookie every minute. |
| `nginx.person-web.conf` | The `/me/` locations, included next to the `/central/` include. |

The profile is laid out fresh from the release; nothing is copied from Central's profile or home. The host's environment file holds paths only. No supplier key, Feishu secret or Central credential reaches a person host: model, speech, Jingliu and Workshop calls go through the account gateway with the person's own sign-in.

## Open a host for one person

Run `server/person.sh` as root on the server from an unpacked archive of the reviewed commit. It takes the deploy lock shared with cloud Muse releases. Root creates only `/var/lib/muse-person/<handle>`; everything inside it is done as the person's user, because the person's Bots can place links there. A handle names the host (for example `libaogang`); nobody needs the person's account ID.

| Step | Command | Result |
|---|---|---|
| Check | `person.sh check <handle> <port>` | Read-only preconditions; the port is in 19801–19899. |
| Prepare | `person.sh prepare <handle> <port> <Feishu name> [department]` | User, directory, profile, configuration, the claim, units and a composition check as that user. Nothing starts. |
| Start | `person.sh start <handle>` | Fence, host, then a self-test inside the host's sandbox as its user: no connection to loopback or private services, no bind outside its port, name resolution and the public site work, no readable key-like file under `/etc` or `/run`. Then the cookie and the front door on loopback. |
| Publish | `person.sh publish` | Adds `/me/` to nginx, tests the configuration and reloads it, checks `/me/` and `/central/`, and enables the units at boot. |

The person then opens `/me/` and signs in with Feishu: the first sign-in whose gateway profile has exactly the claimed Feishu name, in the company directory and the claimed department, locks the host to that account. Before that every other account is refused, and so is anyone with the same name afterwards. Inside the host the person approves their own Muse sign-in once. Neither Central, the account gateway nor Jingliu restarts. `person.sh status` shows each host's lock, and `person.sh unlock <handle>` forgets it so the next matching sign-in claims the host again. When a same-name sign-in is refused, the front door's journal says whether the account is outside the company directory or the claimed department; `person.sh claim <handle> <Feishu name> [department]` corrects the claim of a host that is not locked yet.

## Withdraw

`person.sh rollback <handle>` stops that person's host and removes them from the front door; their directory stays. When nobody is left, it also removes `/me/` from nginx and stops the front door and fence. Each cloud Muse release still has to move person hosts to the new release; until the release kit does that, rerun `prepare` and restart the host after a release.
