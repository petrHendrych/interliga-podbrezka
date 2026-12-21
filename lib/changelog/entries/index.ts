import type { ChangelogEntry } from '../types';
import changelogDialog from './2026-10-26-changelog-dialog';
import matchMoneyChart from './2026-10-26-match-money-chart';
import settleUpButton from './2026-11-07-settle-up-button';
import moneyPageChart from './2026-11-09-money-page-chart';
import bonusPayoutWording from './2026-12-02-bonus-payout-wording';
import slovakCupMatches from './2026-12-22-slovak-cup-matches';

// Listed by hand: a serverless function cannot rely on reading this directory at runtime.
export const CHANGELOG_ENTRIES: ChangelogEntry[] = [
  changelogDialog,
  matchMoneyChart,
  settleUpButton,
  moneyPageChart,
  bonusPayoutWording,
  slovakCupMatches,
];
