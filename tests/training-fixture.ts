import { factoryId, hubId } from '../src/campaign/model';
import { learnerId, newTrainingSession, trainingOrderId, trainingQuantity } from '../src/campaign/training';
import type { PlaceCommand } from '../src/core/types';

export function trainingWithLine() {
  const session = newTrainingSession();
  const line: PlaceCommand[] = [
    { type: 'place', buildingType: 'generator', x: 2, z: 2, rotation: 0 },
    { type: 'place', buildingType: 'extractor', resource: 'ore', x: 3, z: 4, rotation: 1 },
    { type: 'place', buildingType: 'conveyor', x: 4, z: 4, rotation: 1 },
    { type: 'place', buildingType: 'processor', recipe: 'plate', x: 5, z: 4, rotation: 1 },
  ];
  for (const [revision, command] of line.entries()) session.send({ type: 'edit', revision, command });
  const station = session.view().player.factory.buildings.find(building => building.recipe === 'plate')!;
  session.send({ type: 'port', building: station.id, enabled: true });
  session.advance(120);
  return session;
}

export function sendTrainingOrder(session: ReturnType<typeof newTrainingSession>): void {
  session.send({ type: 'route', drone: session.view().drones[0]!.id, from: factoryId(learnerId), to: hubId('foundry'),
    cargo: { plate: trainingQuantity }, contract: trainingOrderId, repeat: false, batteryBelow: null });
}

export function completedTrainingFixture() {
  const session = trainingWithLine();
  sendTrainingOrder(session);
  session.advance(120);
  return session.proof();
}
