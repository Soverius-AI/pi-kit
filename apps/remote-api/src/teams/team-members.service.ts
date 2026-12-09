import { Injectable } from '@nestjs/common';

@Injectable()
export class TeamMembersService {
  private readonly subscribers = new Set<(teamId: string, subject?: string) => void>();

  changed(teamId: string, subject?: string): void {
    for (const listener of this.subscribers) listener(teamId, subject);
  }

  subscribe(listener: (teamId: string, subject?: string) => void): () => void {
    this.subscribers.add(listener);
    return () => this.subscribers.delete(listener);
  }
}
