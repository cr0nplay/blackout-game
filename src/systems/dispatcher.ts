interface ReactionMedia {
  play(id: string, onComplete?: () => void, options?: { loop?: boolean }): Promise<boolean>;
  stop(): void;
}

/** A bounded reaction queue: finish the current gesture, then return to idle. */
export class DispatcherReactions {
  private generation = 0;
  private active: string | null = null;
  private queued: string | null = null;
  private idle = false;

  constructor(private media: ReactionMedia, private onVisible: (visible: boolean) => void, private idleId = 'dispatcher_coffee') {}

  get activeReaction(): string | null { return this.active; }
  get queuedReaction(): string | null { return this.queued; }

  react(id: string): void {
    if (id === this.idleId) {
      if (!this.active && !this.idle) this.run(this.idleId, false);
      return;
    }
    if (this.active) {
      this.queued = this.active === id ? null : id;
      return;
    }
    this.run(id, true);
  }

  private run(id: string, once: boolean): void {
    const generation = ++this.generation;
    this.active = once ? id : null;
    this.idle = !once;
    const finish = () => {
      if (generation !== this.generation) return;
      this.active = null; this.idle = false;
      if (!once) { this.onVisible(false); return; }
      const next = this.queued; this.queued = null;
      this.run(next ?? this.idleId, next !== null);
    };
    void this.media.play(id, finish, { loop: !once }).then(loaded => {
      if (generation !== this.generation) return;
      this.onVisible(loaded);
      if (!loaded) finish();
    }).catch(() => {
      if (generation !== this.generation) return;
      this.onVisible(false); finish();
    });
  }

  stop(): void {
    this.generation++; this.active = null; this.queued = null; this.idle = false;
    this.media.stop(); this.onVisible(false);
  }
}
