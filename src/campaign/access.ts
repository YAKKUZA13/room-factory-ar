import type { SoloOrder, SoloQuote } from './solo-quote';
import type { LessonInput, WorkshopStep } from './workshop-lesson';
import type { CampaignCommand, CampaignView, Role } from './model';

export type CampaignMode = 'multiplayer' | 'solo' | 'training';

export interface CampaignAccess {
  readonly mode: CampaignMode;
  read(previous?: CampaignView): Promise<CampaignView>;
  send(command: CampaignCommand, previous?: CampaignView): Promise<CampaignView>;
  quoteOrder?(command: SoloOrder): SoloQuote | undefined;
  guidance?(view: CampaignView, input?: LessonInput): WorkshopStep & { completed: boolean; plates: number };
  specialization?: {
    available(view: CampaignView): boolean;
    change(role: Role): Promise<CampaignView>;
  };
}
