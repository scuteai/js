---
"@scute/cli": minor
---

Go on when a workspace's reason rule covers a command (the API answers `422` `reason_required` naming the rule):

- `--reason "<why>"` on the vault commands (`vault ls`, `get`, `add`, `set`, `generate` and `run`, `env`, `scute run`, `ssh`) and the helpdesk actions. It is sent once the API asks for it, in the same call again, and kept for the command's later calls.
- In a terminal without `--reason`, the command names the rule, asks for the reason and retries once.
- Without a terminal it names the rule, says to pass `--reason`, does nothing and exits with 2.
- A reason the rule refuses (shorter than 4 characters) is not asked for again: the command exits with 1 and the API's message.
