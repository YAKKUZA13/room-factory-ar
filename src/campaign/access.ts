import type { CampaignCommand, CampaignView, Role } from './model';

export type CampaignMode = 'multiplayer' | 'solo' | 'training';

export interface CampaignAccess {
  readonly mode: CampaignMode;
  read(previous?: CampaignView): Promise<CampaignView>;
  send(command: CampaignCommand): Promise<CampaignView>;
  guidance?(view: CampaignView): { text: string; completed: boolean };
  specialization?: {
    available(view: CampaignView): boolean;
    change(role: Role): Promise<CampaignView>;
  };
}
