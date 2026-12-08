# `@scute/react-hooks`

A React client library for the Scute Auth API and Management API.

## Quick start

Install

```bash
npm install --save @scute/react-hooks
```

## useConsents

The signed-in person's consents (the app's terms and its optional purposes). Loads for the signed-in user, clears on sign-out. Needs `AuthContextProvider` above it.

```tsx
import { useConsents } from "@scute/react-hooks";

function Privacy() {
  const { consents, termsUpToDate, loading, updating, error, update, refresh } = useConsents();
  if (!consents) return null;
  return consents.purposes.map((p) => (
    <label key={p.key}>
      <input
        type="checkbox"
        checked={p.granted}
        disabled={updating}
        onChange={(e) => update({ purposes: { [p.key]: e.target.checked } })}
      />
      {p.label}
    </label>
  ));
}
```

`update({ acceptTerms?, purposes? })` calls `client.updateMyConsents` and keeps the state it answers. `termsUpToDate` is `consents.terms.up_to_date` (null until loaded). Export and erase are on the client: `client.exportMyData()`, `client.eraseMyAccount({ challenge? })`.