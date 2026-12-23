# @scute/cli

Use access tokens and passwords from your Scute vault on the command line.

```sh
npm install -g @scute/cli
```

## Sign in

1. In the dashboard, open **Vault > CLI access** and create an access token.
2. Run `scute login` and paste it.

The token is saved in `~/.config/scute/credentials.json`, readable only by you. In CI, set `SCUTE_VAULT_TOKEN` instead.

## Use a secret

An item can be used here once **Use from the CLI** is on for it in the vault.

```sh
scute vault ls
scute vault run GitHub -- gh repo list
```

`run` starts the command with the secret in its environment, in the variable saved with the item. Pick another variable with `VAR=item`:

```sh
scute vault run AWS_SECRET_ACCESS_KEY="AWS deploy" NPM_TOKEN=npm -- ./release.sh
```

`get` prints one secret, to pipe into a program that reads it from its input:

```sh
scute vault get GitHub | gh auth login --with-token
```

MSPs: `-w <client>` uses a client's vault.

## What a token can do

A token acts as the person who made it. It reads items switched on for the CLI, in its workspace and the clients under it, and nothing else. Each read is in the audit log with the person, the token's name and the command.

It stops working when it expires, when you revoke it, or when the person leaves the workspace. The CLI is refused where the workspace requires an approval or a technician's verification for a checkout: check the item out in the dashboard.

## Options

| Variable | |
|---|---|
| `SCUTE_VAULT_TOKEN` | Access token, instead of `scute login` |
| `SCUTE_BASE_URL` | API address, `https://api.scute.io` by default |
| `SCUTE_CONFIG_DIR` | Where the token is saved |

Exit codes: `run` returns the command's own. Otherwise 1 when Scute refuses, 2 when the command line is wrong.
