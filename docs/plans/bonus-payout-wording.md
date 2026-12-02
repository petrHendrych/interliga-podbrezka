# Requirements

Changelog: improvement (all)

### Overview & Goals

On the match money detail (`/[lang]/money/[matchId]`) every player card has two rows — the
fine and the bonus — and both use the same wording: pill "Zaplatené / Nezaplatené", button
"Zaplatiť". For a bonus that is wrong: the admin does not *collect* money, they *pay it out*
of the team bank. The bonus row, and the bulk button of the "Bonusy" section, switch to the
payout wording in all four locales.

### Scope

**In scope**
- Bonus row of `PlayerMoneyCard` (both in "Pokuty hráčov" and "Bonusy" sections): pill
  `Vyplatené / Nevyplatené`, button `Vyplatiť` (admin) — read-only pill for players too.
- "Bonusy" section's "mark all" button, its confirm title and description.
- sk, cs, hu, sr locale keys; component test updates; changelog entry.

**Out of scope**
- Fine rows and trainer payments keep "Zaplatené / Zaplatiť" (money paid *to* the bank).
- Undo button stays `Vrátiť` for both.
- "Mark whole match paid" button/dialog (`markMatchPaid*`) and the settlement chips.
- Notifications (`bonusPaid` push already says "vyplatený").

### Functional Requirements

1. An admin sees `Vyplatiť` on an unpaid bonus row and `Nevyplatené` next to it; after the
   click the pill reads `Vyplatené` and the button `Vrátiť`.
2. A player (read-only) sees `Vyplatené / Nevyplatené` on the bonus row and still
   `Zaplatené / Nezaplatené` on the fine row of the same card.
3. The bonus section's bulk button reads `Označiť všetky ako vyplatené` and its confirm dialog
   talks about bonuses being paid out.

# Technical Design

### Current Implementation

- `components/money/PlayerMoneyCard.tsx` builds one `toggleLabels: PaidToggleLabels`
  (`paid / unpaid / markPaid / markUnpaid`) and uses it for both `paymentStatus('fine', …)`
  and `paymentStatus('bonus', …)`.
- `app/[lang]/money/[matchId]/page.tsx` passes `cardLabels` from the `money` namespace
  (`t.paid`, `t.unpaid`, `t.markPaid`, `t.markUnpaid`) and creates every section's bulk button
  through `bulkButton(targets)` with `t.markAllPaid*`.
- `PaidToggle` / `PaidStatusPill` (`components/money/PaidToggle.tsx`) are label-agnostic — no
  change needed there.

### Proposed Changes

#### 1. Locales (`locales/{sk,cs,hu,sr}.json`, `money` namespace)

New keys next to `paid / unpaid / markPaid` and `markAllPaid*`:

| key | sk | cs | hu | sr |
|---|---|---|---|---|
| `bonusPaid` | Vyplatené | Vyplaceno | Kifizetve | Isplaćeno |
| `bonusUnpaid` | Nevyplatené | Nevyplaceno | Kifizetetlen | Neisplaćeno |
| `markBonusPaid` | Vyplatiť | Vyplatit | Kifizetés | Isplati |
| `markAllBonusesPaid` | Označiť všetky ako vyplatené | Označit vše jako vyplacené | Összes bónusz megjelölése kifizetettként | Označi sve kao isplaćeno |
| `markAllBonusesPaidTitle` | Označiť všetky ako vyplatené? | Označit vše jako vyplacené? | Megjelölöd az összes bónuszt kifizetettként? | Označiti sve kao isplaćeno? |
| `markAllBonusesPaidDescription` | Všetky nevyplatené bonusy v tejto sekcii sa označia ako vyplatené. Jednotlivé položky vieš kedykoľvek vrátiť späť. | Všechny nevyplacené bonusy v této sekci se označí jako vyplacené. Jednotlivé položky můžeš kdykoliv vrátit zpět. | Ebben a részben minden kifizetetlen bónusz kifizetettként lesz megjelölve. Az egyes tételeket bármikor visszavonhatod. | Svi neisplaćeni bonusi u ovom delu biće označeni kao isplaćeni. Pojedinačne stavke možeš uvek vratiti. |

Hungarian "kifizet" already means "pay out", so the HU pill/button text equals the current
one; separate keys still keep the four files aligned (`locales/locales.test.ts`).

#### 2. Card (`components/money/PlayerMoneyCard.tsx`)

- `PlayerMoneyCardLabels` gains required `bonusPaid`, `bonusUnpaid`, `markBonusPaid`.
- Build a second label set and pick it per kind:

```ts
const fineLabels: PaidToggleLabels = {
  paid: labels.paid, unpaid: labels.unpaid, markPaid: labels.markPaid, markUnpaid: labels.markUnpaid,
};
const bonusLabels: PaidToggleLabels = {
  paid: labels.bonusPaid, unpaid: labels.bonusUnpaid, markPaid: labels.markBonusPaid, markUnpaid: labels.markUnpaid,
};
const paymentStatus = (kind: 'fine' | 'bonus', isPaid: boolean) => {
  const toggleLabels = kind === 'bonus' ? bonusLabels : fineLabels;
  …same JSX as today…
};
```

#### 3. Page (`app/[lang]/money/[matchId]/page.tsx`)

- `cardLabels` adds `bonusPaid: t.bonusPaid`, `bonusUnpaid: t.bonusUnpaid`,
  `markBonusPaid: t.markBonusPaid`.
- `bulkButton` takes the texts as a second argument, defaulting to the existing
  `markAllPaid*`; the "Bonusy" section passes
  `{ label: t.markAllBonusesPaid, title: t.markAllBonusesPaidTitle, description: t.markAllBonusesPaidDescription }`.

#### 4. Changelog entry (`lib/changelog/entries/2026-12-02-bonus-payout-wording.ts`)

Type `improvement`, audience `all`, registered in `lib/changelog/entries/index.ts`. Draft
(sk): "Pri bonusoch v prehľade pokút teraz uvidíš „Vyplatené / Nevyplatené“, aby bolo jasné,
že tie peniaze dostávaš ty." — final four-locale text approved by the developer before the
file is written.

### Architecture Diagram

```mermaid
flowchart LR
  L[locales money.*] --> P["money/[matchId]/page.tsx"]
  P -- cardLabels incl. bonus* --> C[PlayerMoneyCard]
  C -- fineLabels --> F[PaidToggle / PaidStatusPill: fine row]
  C -- bonusLabels --> B[PaidToggle / PaidStatusPill: bonus row]
  P -- markAllBonusesPaid* --> M[MarkAllPaidButton in Bonusy section]
```

### Key Decisions

- **Separate keys rather than a per-kind override inside `PaidToggle`**: `PaidToggle` stays a
  dumb label renderer (it is shared with trainer cards); the card decides which wording a
  row uses.
- **Required, not optional, bonus labels**: the card has one caller; making them required lets
  the type checker catch a missing translation.
- **Bonus bulk button included** (developer's choice), "mark whole match" left as is.

### Edge Cases / Risks

- A card with an unpaid fine and a paid bonus now shows two different words (`Nezaplatené`,
  `Vyplatené`) — intended.
- Dev server keeps stale locales: restart `pnpm dev` before checking the UI.

# Delivery Steps

### ✓ Step 1: Add locale keys
Files: `locales/sk.json`, `locales/cs.json`, `locales/hu.json`, `locales/sr.json`.
Verify: `pnpm test:run locales`.

### ✓ Step 2: Split bonus labels in the card and update its tests
Files: `components/money/PlayerMoneyCard.tsx`, `components/money/PlayerMoneyCard.test.tsx`.
Tests: add `bonusPaid: 'Vyplatené'`, `bonusUnpaid: 'Nevyplatené'`, `markBonusPaid: 'Vyplatiť'`
to the test labels; update the cases that count `markPaid` buttons (fine + bonus now give one
`Zaplatiť` and one `Vyplatiť`; bonus-only mode gives one `Vyplatiť`); the read-only case asserts
`Nezaplatené` on the fine and `Vyplatené` on the bonus; the mixed card case asserts
`Nezaplatené` + `Vyplatené` pills.

### ✓ Step 3: Wire labels and the bonus bulk button on the page
File: `app/[lang]/money/[matchId]/page.tsx`.

### ✓ Step 4: Write the changelog entry
Files: `lib/changelog/entries/2026-12-02-bonus-payout-wording.ts`,
`lib/changelog/entries/index.ts` — after the developer approves the four texts.
Verify: `pnpm test:run lib/changelog`.

### ✓ Step 5: Run the quality check
`pnpm check` (lint + type check + tests) must pass.

# Testing

### Validation Approach

- Unit: `components/money/PlayerMoneyCard.test.tsx` (bonus wording on bonus row, fine wording
  on fine row, read-only pills), `locales/locales.test.ts` (keys aligned),
  `lib/changelog/entries/entries.test.ts` (registry).
- Manual: as admin open `/sk/money/<matchId>` for a match with a 700+ player — bonus row shows
  `Nevyplatené` + `Vyplatiť`, click → `Vyplatené` + `Vrátiť`; "Bonusy" bulk button and dialog
  say "vyplatené"; fine rows unchanged. As a player, same page shows the read-only pills. Spot
  check `/cs`, `/hu`, `/sr`.
- Final: `pnpm check`.
