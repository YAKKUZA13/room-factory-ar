import { it } from 'vitest';
import { playSeason } from './network-economy';

it('plays the stock 4×4 economy over HTTP — foundry', () => playSeason('foundry'));
