import { describe, expect, it } from 'vitest';
import { parseCampaignCommand } from '../../server/campaign-validation';
import { factoryId } from '../../src/campaign/model';
import { newTrainingSession, trainingOrderId, trainingSummary, verifyTrainingProof } from '../../src/campaign/training';
import { completedTrainingFixture, sendTrainingOrder, trainingWithLine } from '../training-fixture';

describe('mandatory campaign training', () => {
  it('starts on an empty workbench and does not advance through an unbuilt line', () => {
    const session = newTrainingSession();
    session.advance(120);
    expect(session.view().minute).toBe(0);
    expect(session.view().player.factory.buildings).toEqual([]);
    expect(trainingSummary(session.view()).text).toContain('генератор');
    expect(() => sendTrainingOrder(session)).toThrow(/контракт/i);
    expect(verifyTrainingProof(session.proof(), parseCampaignCommand)).toBe(false);
  });

  it('requires real plate production, a loaded board and successful receipt', () => {
    const session = trainingWithLine();
    const staged = session.view();
    const source = staged.warehouses.find(store => store.id === factoryId(staged.player.id));
    expect(source?.reservations?.[trainingOrderId]).toEqual({ plate: 2 });
    expect(staged.player.produced.plate).toBe(2);
    expect(verifyTrainingProof(session.proof(), parseCampaignCommand)).toBe(false);
    sendTrainingOrder(session);
    expect(session.view().drones[0]).toMatchObject({ phase: 'pickup', cargo: {} });
    expect(verifyTrainingProof(session.proof(), parseCampaignCommand)).toBe(false);
    session.advance(120);
    expect(session.view().contracts[0]?.accepted).toBe(2);
    expect(trainingSummary(session.view()).completed).toBe(true);
    expect(verifyTrainingProof(session.proof(), parseCampaignCommand)).toBe(true);
  });

  it('rejects fabricated stock, missing dispatch steps, and unbounded replay data', () => {
    const full = completedTrainingFixture();
    expect(verifyTrainingProof({ ...full, actions: full.actions.slice(0, -1) }, parseCampaignCommand)).toBe(false);
    expect(verifyTrainingProof({ ...full, minute: 1e9 }, parseCampaignCommand)).toBe(false);
    expect(verifyTrainingProof({ ...full, actions: Array.from({ length: 65 }, () => full.actions[0]) }, parseCampaignCommand)).toBe(false);
  });
});
