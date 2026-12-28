# @scute/cli

Scute from the command line: move secrets between computers, use them in commands, sign in to servers, and do helpdesk work.

```sh
npm install -g @scute/cli
scute login
```

`scute login` shows a code. Type it in the dashboard under **Vault > CLI access** and choose what this computer may do. In CI, create a token there and set it as `SCUTE_TOKEN`.

## Move a .env file to another computer

```sh
scute env push     # here
scute env pull     # there, in the same repository
```

`--all` does every `.env` file in the repository, each back in its own folder. Ones committed to git and examples are left out.

The item is named after the repository and the file, so both computers find the same one. `pull` writes the file readable only by you. Before either replaces something, it lists the names that change, never the values, and asks. `scute env diff` only compares.

## Use the vault

```sh
scute vault ls
scute vault run GitHub -- gh repo list
scute vault run AWS_SECRET_ACCESS_KEY="AWS deploy" NPM_TOKEN=npm -- ./release.sh
scute vault get GitHub | gh auth login --with-token
scute vault add GitHub --env GITHUB_TOKEN
scute vault set GitHub
scute vault generate "Office Wi-Fi" --copy
```

`run` starts the command with the secret in its environment, in the variable saved with the item or the one you name. An item made elsewhere can be used here once **Use from the CLI** is on for it in the vault. `add` and `set` take the secret typed unseen, piped in, or from `--file`. `generate` makes a strong password. `--copy`, also on `get`, puts the secret on the clipboard for 30 seconds instead of printing it.

## Work in one client

```sh
scute use            # which you can work in
scute use contoso    # from now on, instead of -w contoso
scute use --clear
```

## Tab completion

Add to `~/.zshrc` (or `~/.bashrc`, with `bash`):

```sh
eval "$(scute completion zsh)"
```

## List what a project needs

```sh
scute init GITHUB_TOKEN=GitHub --env store/.env
scute run -- npm start
```

`init` writes `scute.json`. It holds the names of items, not secrets, so commit it. The first `scute run` in a project shows what it asks for and asks you, and does so again when that changes, because the file comes with the code.

## Sign in to a server

```sh
scute vault add "Office router" --file ~/.ssh/router --username admin --url 10.0.0.1
scute ssh "Office router"
```

The key goes into an ssh-agent that lives for the one connection. It is never written to disk. Mac and Linux.

## Helpdesk, approvals, logs

```sh
scute helpdesk find pat
scute verify pat@contoso.com
scute helpdesk unlock pat@contoso.com
scute approvals
scute approvals approve 3f2a91c0
scute logs --follow
```

These need more than a computer normally gets: `scute login --allow helpdesk,approvals`. An action that takes a verification or an approval asks for it and goes on once it is there.

## What a computer can do

It acts as the person who approved it, in that workspace and the clients under it (`-w <client>`), within what they ticked. Each read of an item is in the audit log. It stops when it expires, on `scute logout`, when it is revoked in the dashboard, or when the person leaves.

Where a workspace requires an approval or a technician's verification to see a password, the vault commands are refused: check the item out in the dashboard. The same goes for approving where approvers have to verify themselves.

## When a workspace asks for a reason

A workspace can have a rule that asks for a typed reason before an action runs. Nobody approves it; the reason goes in the audit log. The vault commands (`vault ls`, `get`, `add`, `set`, `generate` and `run`, `env`, `scute run`, `ssh`) and the helpdesk actions can meet such a rule.

```sh
scute vault get GitHub --reason "Rotating the deploy key, ticket 4821"
scute helpdesk lock pat@contoso.com --reason "Stolen laptop, ticket 4821"
```

- In a terminal, without `--reason`, the command names the rule, asks `Reason:` and goes on with what you type.
- In a script or CI there is nobody to ask: without `--reason` the command names the rule, says to pass `--reason "<why>"`, does nothing and exits with 2.
- A reason is 4 to 2000 characters. One the rule refuses is not asked for again: the command stops with the API's message and exits with 1.
- `--reason` is sent only once the API asks for it. A command that reads several items is asked once and gives the same reason for each.
- On a helpdesk action that needs an approval instead, `--reason` is the reason of the approval request.

## Settings

| Variable | |
|---|---|
| `SCUTE_TOKEN` | Access token, instead of `scute login` |
| `SCUTE_BASE_URL` | API address, `https://api.scute.io` by default |
| `SCUTE_CONFIG_DIR` | Where the sign-in is saved, `~/.config/scute` by default |
| `SCUTE_NO_BROWSER` | Don't open the browser on `scute login` |

Exit codes: `run` and `ssh` return the command's own. Otherwise 1 when Scute refuses, 2 when the command line is wrong or you say no.
