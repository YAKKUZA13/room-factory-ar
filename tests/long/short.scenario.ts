import { it } from 'vitest';
import { playSeason } from './network-economy';

it('measures two daily 90-minute shifts on the same stock 4×4 world', () => playSeason('short'));
