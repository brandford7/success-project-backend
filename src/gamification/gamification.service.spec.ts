import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { GamificationService } from './gamification.service';
import { PredictedOutcome } from './entities/prediction.entity';
import { TipStatus } from '../tips/entities/tip.entity';
import { User } from '../users/entities/user.entity';

const user = (vip = false): User => {
  const u = new User();
  u.id = 'u1';
  u.roles = [{ name: 'user' }] as any;
  u.isVip = vip;
  u.vipExpiresAt = vip ? new Date(Date.now() + 86_400_000) : null;
  return u;
};

function build(tip: unknown) {
  const predictions: any = {
    create: jest.fn((x) => x),
    save: jest.fn((x) => Promise.resolve({ id: 'p1', ...x })),
  };
  const tips: any = { findOne: jest.fn().mockResolvedValue(tip) };
  const service = new GamificationService(
    predictions,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    tips,
    {} as any,
    { notifyPredictionsSettled: jest.fn() } as any,
  );
  return { service, predictions };
}

const future = () => new Date(Date.now() + 3_600_000);
const dto = { tipId: 't1', predictedOutcome: PredictedOutcome.WIN };

describe('GamificationService.submitPrediction (abuse guards)', () => {
  it('accepts a prediction on an open tip', async () => {
    const { service, predictions } = build({
      id: 't1',
      status: TipStatus.PENDING,
      kickoffTime: future(),
      isVip: false,
    });
    await service.submitPrediction(user(), dto);
    expect(predictions.save).toHaveBeenCalled();
  });

  it('is closed once kickoff has passed', async () => {
    const { service } = build({
      id: 't1',
      status: TipStatus.PENDING,
      kickoffTime: new Date(Date.now() - 1000),
      isVip: false,
    });
    await expect(service.submitPrediction(user(), dto)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('is closed once the tip has been resulted, even if kickoff is in the future', async () => {
    const { service } = build({
      id: 't1',
      status: TipStatus.WON,
      kickoffTime: future(),
      isVip: false,
    });
    await expect(service.submitPrediction(user(), dto)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('predictions are final: a second attempt hits the unique constraint -> 409', async () => {
    const { service, predictions } = build({
      id: 't1',
      status: TipStatus.PENDING,
      kickoffTime: future(),
      isVip: false,
    });
    predictions.save.mockRejectedValue({ code: '23505' });
    await expect(service.submitPrediction(user(), dto)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('does not swallow unexpected database errors as conflicts', async () => {
    const { service, predictions } = build({
      id: 't1',
      status: TipStatus.PENDING,
      kickoffTime: future(),
      isVip: false,
    });
    predictions.save.mockRejectedValue(new Error('connection lost'));
    await expect(service.submitPrediction(user(), dto)).rejects.toThrow(
      'connection lost',
    );
  });

  it('non-VIP users cannot predict premium tips', async () => {
    const { service } = build({
      id: 't1',
      status: TipStatus.PENDING,
      kickoffTime: future(),
      isVip: true,
    });
    await expect(
      service.submitPrediction(user(false), dto),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.submitPrediction(user(true), dto),
    ).resolves.toBeDefined();
  });

  it('404s for an unknown tip', async () => {
    const { service } = build(null);
    await expect(service.submitPrediction(user(), dto)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
