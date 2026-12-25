import { GamificationService } from './gamification.service';
import { Tip, TipStatus } from '../tips/entities/tip.entity';
import { Prediction, PredictedOutcome } from './entities/prediction.entity';

/**
 * Settlement hook isolation: the push goes out only AFTER the settlement
 * transaction has committed, and a push failure can never fail settlement.
 */
function build(notify: jest.Mock) {
  const order: string[] = [];
  const tip = Object.assign(new Tip(), {
    id: 't1',
    status: TipStatus.WON,
    odds: 2.5,
    homeScore: null,
    awayScore: null,
  });
  const pred = Object.assign(new Prediction(), {
    id: 'p1',
    userId: 'u1',
    tipId: 't1',
    predictedOutcome: PredictedOutcome.WIN,
    predictedHomeScore: null,
    predictedAwayScore: null,
    createdAt: new Date(),
  });
  const manager: any = {
    getRepository: (e: unknown) =>
      e === Tip
        ? { findOne: jest.fn().mockResolvedValue(tip) }
        : {
            find: jest.fn().mockResolvedValue([pred]),
            update: jest.fn().mockResolvedValue({}),
          },
    query: jest.fn().mockResolvedValue([{ id: 'ledger-1' }]),
  };
  const dataSource: any = {
    transaction: jest.fn(async (cb: any) => {
      order.push('tx:start');
      await cb(manager);
      order.push('tx:commit');
    }),
  };
  const profiles: any = {
    find: jest.fn().mockResolvedValue([{ userId: 'u1', currentWinStreak: 3 }]),
    findOne: jest.fn().mockResolvedValue(null),
  };
  const badges: any = { find: jest.fn().mockResolvedValue([]) };
  const userBadges: any = { find: jest.fn().mockResolvedValue([]) };
  const notifications: any = {
    notifyPredictionsSettled: notify.mockImplementation(
      async (...a: unknown[]) => {
        order.push('push');
        return a;
      },
    ),
  };
  const service = new GamificationService(
    {} as any,
    profiles,
    badges,
    userBadges,
    {} as any,
    {} as any,
    dataSource,
    notifications,
  );
  return { service, order };
}

const flush = () => new Promise((r) => setImmediate(r));

describe('settlement -> push hook', () => {
  it('sends the push strictly after the transaction commits, with points and streak', async () => {
    const notify = jest.fn();
    const { service, order } = build(notify);
    const res = await service.settleTip('t1');
    await flush();
    expect(res).toEqual({ settled: 1 });
    expect(order).toEqual(['tx:start', 'tx:commit', 'push']);
    const items = notify.mock.calls[0][0];
    expect(items).toEqual([
      expect.objectContaining({
        userId: 'u1',
        predictionId: 'p1',
        tipId: 't1',
        status: 'correct',
        points: 12,
        winStreak: 3,
      }),
    ]);
  });

  it('a push failure never fails or delays settlement', async () => {
    const notify = jest.fn();
    const { service } = build(notify);
    notify.mockRejectedValue(new Error('push service down'));
    await expect(service.settleTip('t1')).resolves.toEqual({ settled: 1 });
    await flush(); // the rejected promise is handled internally (no unhandled rejection)
  });

  it('a failure while preparing the push (e.g. profile read) is also isolated', async () => {
    const notify = jest.fn();
    const { service } = build(notify);
    (service as any).profiles.find.mockRejectedValue(new Error('db blip'));
    await expect(service.settleTip('t1')).resolves.toEqual({ settled: 1 });
    await flush();
    expect(notify).not.toHaveBeenCalled();
  });

  it('does not push when the transaction itself fails', async () => {
    const notify = jest.fn();
    const { service } = build(notify);
    (service as any).dataSource.transaction.mockRejectedValue(
      new Error('tx failed'),
    );
    await expect(service.settleTip('t1')).rejects.toThrow('tx failed');
    expect(notify).not.toHaveBeenCalled();
  });
});
