/**
 * The two example cards in the `ask` description: one tiny, one with options.
 * Kept as data so a test can check they pass the cold-reader notes.
 */
export const ASK_EXAMPLES = [
  {
    id: 'drop-coupons-v1',
    kind: 'question',
    title: 'Can I drop the legacy `coupons_v1` table?',
    background:
      '`coupons_v1` is the coupon table from before the 2023 promotions rewrite. No code in `src/` reads or writes it, but its link to `orders` blocks the promotions migration.',
    recommendation: 'Yes. I will keep a dump in `backups/`.',
    priority: 'P3',
    priority_reason: 'The migration can wait a day; nothing else depends on it yet.',
    impact: 'Cannot be undone except from that dump.',
    other_facts: [
      'Query log: one SELECT per night from host 10.0.4.7, which I could not identify.',
      'Not checked: reports or scripts outside this repo.',
    ],
  },
  {
    id: 'guest-cart-merge',
    kind: 'single_choice',
    title: 'When a guest logs in, what should happen to the cart they built as a guest?',
    background:
      'A visitor can fill a cart before logging in, and may already have a saved cart on their account. The code has two half-written ways of combining them, and the tests expect different results.',
    options: [
      {
        id: 'merge',
        label: 'Merge both carts',
        description: 'Keep every item. Same product in both: keep the larger quantity.',
      },
      {
        id: 'replace',
        label: 'Guest cart wins',
        description:
          'The saved cart is discarded. Simplest, but a returning customer loses what they saved.',
      },
    ],
    recommendation: 'Merge: no customer loses items.',
    impact: 'I will delete the other code path and its tests.',
    priority: 'P1',
    priority_reason: 'The checkout work is blocked until this is decided.',
  },
];
