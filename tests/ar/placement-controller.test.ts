import * as THREE from 'three';
import { expect, it } from 'vitest';
import { isTableSurface, PlacementController } from '../../src/ar/placement-controller';
import type { RigidPose } from '../../src/ar/tracking-port';

it('keeps the previous table position when a vertical surface is detected', () => {
  const camera = new THREE.PerspectiveCamera();
  const controller = new PlacementController();
  const table:RigidPose = {position:[1,.8,0],quaternion:[0,0,0,1]};
  const wall:RigidPose = {position:[1,2,3],quaternion:[Math.SQRT1_2,0,0,Math.SQRT1_2]};
  expect(isTableSurface(wall)).toBe(false);
  expect(isTableSurface({...table,position:[NaN,2,3]})).toBe(false);
  const initial = controller.setFromHitTest(table,camera);
  expect(initial.position).toEqual(table.position);
  expect(controller.setFromHitTest(wall,camera)).toEqual(initial);
});
