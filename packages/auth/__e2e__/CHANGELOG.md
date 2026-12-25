# @scute/sdk-e2e

## 0.1.1-next.3

### Patch Changes

- Updated dependencies [c50139b]
  - @scute/js-core@0.10.0-next.8
  - @scute/auth-ui-react@0.4.0-next.8
  - @scute/react-hooks@0.9.0-next.8

## 0.1.1-next.2

### Patch Changes

- Updated dependencies [86c8baf]
  - @scute/js-core@0.10.0-next.7
  - @scute/react-hooks@0.9.0-next.7
  - @scute/auth-ui-react@0.4.0-next.7

## 0.1.1-next.1

### Patch Changes

- Updated dependencies [5c475f5]
- Updated dependencies [18330c0]
- Updated dependencies [d921a80]
- Updated dependencies [888d73f]
- Updated dependencies [a2df918]
- Updated dependencies [0545e2a]
- Updated dependencies [91100a2]
- Updated dependencies [ed6b3e9]
- Updated dependencies [7f2e463]
- Updated dependencies [c6c0ea0]
- Updated dependencies [60de266]
- Updated dependencies [60de266]
- Updated dependencies [91100a2]
  - @scute/auth-ui-react@0.4.0-next.6
  - @scute/js-core@0.10.0-next.6
  - @scute/react-hooks@0.9.0-next.6

## 0.1.1-next.0

### Patch Changes

- Updated dependencies [f405658]
  - @scute/auth-ui-react@0.4.0-next.5
  - @scute/js-core@0.10.0-next.5
  - @scute/react-hooks@0.9.0-next.5

## 0.1.0

### Minor Changes

- Clear the session on a rejected refresh so a dead refresh token (stale post-0.7 migration cookie, revoked or cleaned-up session, or flushed token store) drops the user to a clean login instead of looping refresh/401 forever.
