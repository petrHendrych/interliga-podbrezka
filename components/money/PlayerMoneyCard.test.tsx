import {
  describe, expect, it, vi,
} from 'vitest';
import { render, screen } from '@testing-library/react';
import type { MatchMoneyActionError } from '@/lib/match-money-actions';
import { PlayerMoneyCard, type PlayerMoneyCardPlayer, type PlayerMoneyRow } from './PlayerMoneyCard';

vi.mock('@/lib/match-money-actions', () => ({
  applyMatchMoney: vi.fn(),
}));

const errors: Record<MatchMoneyActionError, string> = {
  unauthorized: 'Nemáte oprávnenie',
  notFound: 'Záznam sa nenašiel',
  noBonus: 'Hráč nemá bonus',
  invalid: 'Neplatná hodnota',
  invalidFaultSplit: 'Neplatné rozdelenie chýb',
  paidLocked: 'Už zaplatené',
  unknown: 'Neznáma chyba',
};

const labels = {
  paid: 'Zaplatené',
  unpaid: 'Nezaplatené',
  markPaid: 'Zaplatiť',
  markUnpaid: 'Vrátiť',
  bonusPaid: 'Vyplatené',
  bonusUnpaid: 'Nevyplatené',
  markBonusPaid: 'Vyplatiť',
  total: 'Spolu',
  faults: 'Chyby',
  fine: 'Pokuta',
  bonus: 'Bonus',
  you: 'Ty',
};

const basePlayer: PlayerMoneyCardPlayer = {
  user_id: 'u1',
  user_name: 'Ján Novák',
  external_player_id: null,
  total: 712,
  faults: 2,
  calculated_fine: 3,
  streak_fine: 10,
  bonus_received: 40,
  is_paid: false,
  is_bonus_paid: false,
};

function renderCard(
  overrides: Partial<PlayerMoneyCardPlayer> = {},
  rows?: ReadonlyArray<PlayerMoneyRow>,
  viewer: { canEdit?: boolean; isOwn?: boolean } = {},
) {
  return render(
    <PlayerMoneyCard
      matchId={44568}
      player={{ ...basePlayer, ...overrides }}
      labels={labels}
      errors={errors}
      rows={rows}
      canEdit={viewer.canEdit}
      isOwn={viewer.isOwn}
    />,
  );
}

describe('PlayerMoneyCard for a substitute', () => {
  it('shows the substitute\'s own faults and fine, with no total and a substitution badge', () => {
    render(
      <PlayerMoneyCard
        matchId={44990}
        player={{
          ...basePlayer,
          total: 155,
          faults: 2,
          calculated_fine: 8,
          streak_fine: 0,
          bonus_received: 0,
          substitution_role: 'minor',
        }}
        labels={{ ...labels, substitution: 'Striedal' }}
        errors={errors}
        rows={['fine']}
      />,
    );

    expect(screen.getByText('Striedal')).toBeInTheDocument();
    expect(screen.queryByText('155')).not.toBeInTheDocument();
    expect(screen.getByText('–')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
    expect(screen.getByText('8 €')).toBeInTheDocument();
  });

  it('shows the position total for the player who held it', () => {
    renderCard({ substitution_role: 'major', total: 641 });
    expect(screen.getByText('641')).toBeInTheDocument();
  });
});

describe('PlayerMoneyCard', () => {
  it('shows the fine as calculated_fine + streak_fine, the bonus, total and faults', () => {
    renderCard();

    expect(screen.getByText('Ján Novák')).toBeInTheDocument();
    expect(screen.getByText('13 €')).toBeInTheDocument();
    expect(screen.getByText('40 €')).toBeInTheDocument();
    expect(screen.getByText('712')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
  });

  it('renders a pay toggle for the fine and a pay-out toggle for the bonus when both are owed', () => {
    renderCard();

    expect(screen.getByRole('button', { name: labels.markPaid })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: labels.markBonusPaid })).toBeInTheDocument();
    expect(screen.getByText(labels.unpaid)).toBeInTheDocument();
    expect(screen.getByText(labels.bonusUnpaid)).toBeInTheDocument();
  });

  it('renders no fine toggle when nothing is owed', () => {
    renderCard({ calculated_fine: 0, streak_fine: 0 });

    expect(screen.getByText('0 €')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: labels.markPaid })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: labels.markBonusPaid })).toBeInTheDocument();
  });

  it('renders no bonus toggle when no bonus was earned', () => {
    renderCard({ bonus_received: 0 });

    expect(screen.getByText('0 €')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: labels.markPaid })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: labels.markBonusPaid })).not.toBeInTheDocument();
  });

  it('renders no toggles at all when there is no money to settle', () => {
    renderCard({ calculated_fine: 0, streak_fine: 0, bonus_received: 0 });

    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('offers to undo a paid fine while the bonus is still unpaid', () => {
    renderCard({ is_paid: true });

    expect(screen.getByRole('button', { name: labels.markUnpaid })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: labels.markBonusPaid })).toBeInTheDocument();
  });

  it('falls back to initials when no photo is mapped', () => {
    renderCard();

    expect(screen.getByText('JN')).toBeInTheDocument();
  });

  it('renders only the bonus row and the total tile in bonus-only mode', () => {
    renderCard({}, ['bonus']);

    expect(screen.getByText('40 €')).toBeInTheDocument();
    expect(screen.getByText('712')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: labels.markBonusPaid })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: labels.markPaid })).not.toBeInTheDocument();
    expect(screen.queryByText('13 €')).not.toBeInTheDocument();
    expect(screen.queryByText(labels.fine)).not.toBeInTheDocument();
    expect(screen.queryByText(labels.faults)).not.toBeInTheDocument();
  });

  it('shows the amounts and paid state read-only, with no button, when the viewer cannot edit', () => {
    renderCard(
      { calculated_fine: 6, streak_fine: 10, is_bonus_paid: true },
      undefined,
      { canEdit: false },
    );

    expect(screen.getByText('16 €')).toBeInTheDocument();
    expect(screen.getByText('40 €')).toBeInTheDocument();
    expect(screen.getByText(labels.unpaid)).toBeInTheDocument();
    expect(screen.getByText(labels.bonusPaid)).toBeInTheDocument();
    expect(screen.queryByText(labels.paid)).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('shows no pill in read-only mode for a row with nothing owed', () => {
    renderCard(
      { calculated_fine: 0, streak_fine: 0, bonus_received: 0 },
      undefined,
      { canEdit: false },
    );

    expect(screen.queryByText(labels.unpaid)).not.toBeInTheDocument();
    expect(screen.queryByText(labels.bonusUnpaid)).not.toBeInTheDocument();
  });

  it('marks the viewer\'s own card and leaves other cards unmarked', () => {
    const { unmount } = renderCard({}, undefined, { isOwn: true });
    expect(screen.getByText(labels.you)).toBeInTheDocument();
    unmount();

    renderCard();
    expect(screen.queryByText(labels.you)).not.toBeInTheDocument();
  });

  it('shows an unpaid pill for the fine and a paid-out pill for the bonus in the same card', () => {
    renderCard({ is_bonus_paid: true });

    expect(screen.getByText(labels.unpaid)).toBeInTheDocument();
    expect(screen.getByText(labels.bonusPaid)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: labels.markPaid })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: labels.markUnpaid })).toBeInTheDocument();
  });
});
