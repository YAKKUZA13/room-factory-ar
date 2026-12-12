import { deliveryLesson } from '../../src/campaign/delivery-lesson';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseCampaignCommand } from '../../server/campaign-validation';
import type { FactoryCommand } from '../../src/core/types';
import { factoryId } from '../../src/campaign/model';
import { openTrainingCampaign, newTrainingSession, trainingOrderId, trainingSummary, verifyTrainingProof } from '../../src/campaign/training';
import { completedTrainingFixture, sendTrainingOrder, trainingWithLine } from '../training-fixture';

describe('mandatory campaign training', () => {
  afterEach(() => vi.unstubAllGlobals());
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

  it('tracks actual reserved and loaded quantities and pays only once across tabs and reloads', async () => {
    const ready = trainingWithLine();
    let saved = JSON.stringify(ready.proof());
    vi.stubGlobal('localStorage', { getItem: () => saved, setItem: (_key: string, value: string) => { saved = value; } });
    vi.useFakeTimers();
    try {
      const first = openTrainingCampaign();
      const second = openTrainingCampaign();
      const original = await first.read();
      const stale = await second.read();
      expect(deliveryLesson(original, trainingOrderId)).toMatchObject({ phase: 'reserved', reserved: 2, aboard: 0 });
      sendTrainingOrder(ready);
      const route = ready.proof().actions.at(-1)!.command;
      const pickup = await first.send(route);
      expect(deliveryLesson(pickup, trainingOrderId)).toMatchObject({ phase: 'pickup', reserved: 2, aboard: 0 });
      await expect(second.send(route)).rejects.toThrow(/вкладке/);
      expect(deliveryLesson(await second.read(stale), trainingOrderId)?.phase).toBe('pickup');
      await expect(second.send(route)).rejects.toThrow(/уже в пути/);
      const restarted = openTrainingCampaign();
      await restarted.read();
      vi.advanceTimersByTime(6 * original.minuteMs);
      expect(deliveryLesson(await restarted.read(), trainingOrderId)).toMatchObject({ phase: 'loaded', reserved: 0, aboard: 2 });
      vi.advanceTimersByTime(original.minuteMs);
      expect(deliveryLesson(await restarted.read(), trainingOrderId)?.phase).toBe('outbound');
      vi.advanceTimersByTime(5 * original.minuteMs);
      const delivered = await restarted.read();
      expect(deliveryLesson(delivered, trainingOrderId)).toMatchObject({ phase: 'accepted', reserved: 0, aboard: 0 });
      expect(delivered.player.factory.credits).toBe(original.player.factory.credits + 36);
      for (const tab of [first, second, openTrainingCampaign()]) {
        expect((await tab.read()).player.factory.credits).toBe(delivered.player.factory.credits);
        await expect(tab.send(route)).rejects.toThrow(/пройдено/);
      }
      expect(verifyTrainingProof(JSON.parse(saved), parseCampaignCommand)).toBe(true);
    } finally { vi.useRealTimers(); }
  });

  it('rejects fabricated stock, missing dispatch steps, and unbounded replay data', () => {
    const full = completedTrainingFixture();
    expect(verifyTrainingProof({ ...full, actions: full.actions.slice(0, -1) }, parseCampaignCommand)).toBe(false);
    expect(verifyTrainingProof({ ...full, minute: 1e9 }, parseCampaignCommand)).toBe(false);
    expect(verifyTrainingProof({ ...full, actions: Array.from({ length: 65 }, () => full.actions[0]) }, parseCampaignCommand)).toBe(false);
  });

  it('distinguishes incorrect orientation, broken belts, disabled generators and unconnected ports', () => {
    const session = newTrainingSession();
    const edit = (command: FactoryCommand) => session.send({ type: 'edit', revision: session.view().player.revision, command });
    const inspect = (selected: string) => trainingSummary(session.view(), { tool: { mode: 'inspect' }, selected, pending: null });
    edit({ type: 'place', buildingType: 'generator', x: 0, z: 0, rotation: 0 });
    edit({ type: 'place', buildingType: 'extractor', x: 9, z: 6, rotation: 1 });
    expect(inspect('b2').target).toBe('inspector-rotate-right');
    edit({ type: 'rotate', id: 'b2', clockwise: true });
    edit({ type: 'place', buildingType: 'conveyor', x: 9, z: 5, rotation: 0 });
    expect(inspect('b3').text).toContain('назад');
    edit({ type: 'rotate', id: 'b3', clockwise: false });
    edit({ type: 'place', buildingType: 'processor', recipe: 'plate', x: 7, z: 5, rotation: 0 });
    session.send({ type: 'port', building: 'b4', enabled: true });
    session.advance(120);
    expect(session.view().minute).toBe(0);
    expect(trainingSummary(session.view()).title).toContain('Разрыв');
    edit({ type: 'place', buildingType: 'conveyor', x: 8, z: 5, rotation: 3 });
    edit({ type: 'toggle', id: 'b1', enabled: false });
    expect(inspect('b1').target).toBe('inspector-toggle');
    session.advance(120);
    expect(session.view().minute).toBe(0);
    edit({ type: 'toggle', id: 'b1', enabled: true });
    edit({ type: 'place', buildingType: 'extractor', x: 2, z: 0, rotation: 0 });
    expect(trainingSummary(session.view()).text).toContain('Мощности');
    edit({ type: 'toggle', id: 'b6', enabled: false });
    session.advance(120);
    expect(trainingSummary(session.view())).toMatchObject({ target: 'lesson-map', plates: 2 });
    sendTrainingOrder(session);
    session.advance(120);
    expect(verifyTrainingProof(session.proof(), parseCampaignCommand)).toBe(true);
  });

  it('can finish after many corrections, including rebuilding with new IDs and a live port', () => {
    const session = newTrainingSession();
    const edit = (command: FactoryCommand) => session.send({ type: 'edit', revision: session.view().player.revision, command });
    edit({ type: 'place', buildingType: 'generator', x: 4, z: 4, rotation: 0 });
    edit({ type: 'place', buildingType: 'processor', x: 0, z: 1, rotation: 0, recipe: 'plate' });
    session.send({ type: 'port', building: 'b2', enabled: true });
    for (let n = 0; n < 85; n++) {
      const sequence = session.view().sequence!;
      edit({ type: 'place', buildingType: 'conveyor', x: 8, z: 4, rotation: 1 });
      edit({ type: 'remove', id: session.view().player.factory.buildings.at(-1)!.id });
      expect(session.view().sequence).toBeGreaterThan(sequence);
      expect(session.proof().actions.length).toBeLessThan(64);
    }
    expect(session.view().player.factory.buildings).toHaveLength(2);
    expect(session.view().player.ports).toEqual(['b2']);
    edit({ type: 'place', buildingType: 'extractor', x: 2, z: 1, rotation: 3 });
    edit({ type: 'place', buildingType: 'conveyor', x: 1, z: 1, rotation: 3 });
    for (let n = 0; n < 20 && !session.view().player.produced.plate; n++) session.advance(1);
    expect(session.view().player.produced.plate).toBe(1);
    for (let n = 0; n < 80; n++) edit({ type: 'rotate', id: 'b1', clockwise: true });
    expect(session.view().player.produced.plate).toBe(1);
    session.advance(120);
    sendTrainingOrder(session);
    expect(verifyTrainingProof({ ...session.proof(), completed: true }, parseCampaignCommand)).toBe(false);
    session.advance(120);
    expect(verifyTrainingProof(session.proof(), parseCampaignCommand)).toBe(true);
    expect(JSON.stringify(session.proof()).length).toBeLessThan(7600);
  });

  it('resumes a full legacy log at dispatch and rejects inconsistent results', async () => {
    const old = trainingWithLine().proof();
    while (old.actions.length < 64) old.actions.push({ minute: old.minute, command: { type: 'port', building: 'b4', enabled: true } });
    let saved = JSON.stringify(old);
    vi.stubGlobal('localStorage', { getItem: () => saved, setItem: (_key: string, value: string) => { saved = value; } });
    const access = openTrainingCampaign();
    expect(trainingSummary(await access.read()).plates).toBe(2);
    const route = completedTrainingFixture().actions.at(-1)!.command;
    await access.send(route);
    const compact = JSON.parse(saved);
    expect(compact.actions.length).toBeLessThan(64);
    expect(verifyTrainingProof(compact, parseCampaignCommand)).toBe(false);
    compact.minute = completedTrainingFixture().minute;
    expect(verifyTrainingProof(compact, parseCampaignCommand)).toBe(true);
    compact.actions[2].command.command.rotation = 3;
    expect(verifyTrainingProof(compact, parseCampaignCommand)).toBe(false);
  });
});
