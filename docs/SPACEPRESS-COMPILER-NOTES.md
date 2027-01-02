# SpacePress `1.0.1` Compiler Notes & Guardrails

This document records the TypeScript and JSX patterns verified against **SpacePress `1.0.1`** in this repository. Following these rules avoids WASM compiler crashes (including 4096 MB OOM failures) and keeps `npm run check`, `npm run wp:build`, `npm run typecheck`, and `npm run sf:check` green.

## 1. Avoid custom type predicates (`v is T`)

Do not declare custom type-guard predicates such as `function isRecord(v: unknown): v is Record<string, unknown>`. Return a nullable value instead and bind dynamic property reads to locals.

```ts
// Prefer
function asPlainObject(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

const obj = asPlainObject(input);
if (!obj) return null;
const rawName = obj.name;
```

## 2. Bind `Array.isArray(obj.prop)` before narrowing

Read array properties into a local variable before checking `Array.isArray(...)`, then cast the local to `unknown[]`.

```ts
// Prefer
const prop = obj.items;
if (!Array.isArray(prop)) {
  throw new Error("items must be an array.");
}
const arr = prop as unknown[];
```

## 3. Initialize `let` variables before `if`/`else`

SpacePress may infer `T | undefined` for uninitialized `let` variables even when all branches assign to them. Always provide an initial value.

```ts
// Prefer
let label = "";
if (flag) {
  label = "Active";
} else {
  label = "Inactive";
}
```

## 4. Split `typeof x !== "number"` from integer/range checks

When narrowing `unknown` values, separate the `typeof` check from `Number.isInteger(x)` and numeric comparisons.

```ts
// Prefer
const raw = obj.count;
if (typeof raw !== "number") {
  throw new Error("count must be a number.");
}
if (!Number.isInteger(raw) || raw < 0) {
  throw new Error("count must be a non-negative integer.");
}
```

## 5. Guard discriminated-union fields in separate branches

Narrow union results with explicit field checks so **both** `tsc --noEmit` and the SpacePress compiler agree on the narrowed types.

```ts
// Prefer
if (res.ok) {
  const data = res.data;
  if (!data) {
    throw new Error("Missing response data.");
  }
  return data;
}
const errMsg = typeof res.error === "string" ? res.error : "Request failed.";
throw new Error(errMsg);
```

## 6. Avoid unsafe DB casts and generic higher-order DB callbacks

- Do not use `as never` or `as unknown as` casts on database handles or row types.
- Avoid generic higher-order helper functions that accept arbitrary collection callbacks.
- Use direct typed `list` / `create` / `update` loops per table (as in `sp/lib/migration-extended.ts`).

## 7. Use `webcrypto.subtle` ECDH P-256

Use `webcrypto.subtle` for ECDH P-256 key agreement instead of Node's legacy `createECDH` API.

## 8. Keep `Promise.all([...])` at 4 items or fewer

Split larger fan-outs into sequential batches of at most 4 promises per `Promise.all([...])` call (see `exportMigrationExtendedModules` in `sp/lib/migration-extended.ts` and `buildMigrationBundleFromDb` in `sp/lib/migration-export.ts`).

## 9. Use `as const` on route string arrays passed to `<Link href={...}>`

When mapping over route strings rendered by typed `<Link href={...}>` components, add `as const` so the literal union type is preserved.

```ts
const NAV_LINKS = [
  { href: "/workspace", label: "People" },
  { href: "/workspace/schedule", label: "Schedule" },
] as const;
```

## 10. Use explicit `? (...) : null` ternaries in JSX and render `state.error.message`

- When SpacePress warns about `unknown | null | JSX.Element`, use an explicit ternary (`cond ? (<div />) : null`) instead of `cond && <div />`.
- Render `state.error.message` (not `state.error`) in JSX error banners.

## 11. Cast `Buffer.prototype.toString(...)` to `string`

Explicitly cast encoded buffer outputs so SpacePress narrows them reliably as `string`:

```ts
const b64 = buf.toString("base64url") as string;
const hex = buf.toString("hex") as string;
```

## 12. Clear an optional text column with `""` when `null` crashes the compiler

In `PUT /clm-mobile/v1/shepherding-calls`, typing the value for the optional text column `notesEncrypted` as `string | null` instead of `string | undefined` was enough to crash the hosted compiler at 4096 MB. Nothing else had changed. Store `""` there, and treat `""` and `null` alike when reading.
