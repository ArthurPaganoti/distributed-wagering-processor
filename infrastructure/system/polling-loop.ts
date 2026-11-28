import type { LoggerService, OnModuleDestroy } from '@nestjs/common';

export interface PollingLoopSettings {
  readonly name: string;
  readonly idlePauseMilliseconds: number;
  readonly failurePauseMilliseconds: number;
}

export type PollingTask = () => Promise<boolean>;

export class PollingLoop implements OnModuleDestroy {
  private running = false;
  private pollingLoop: Promise<void> | undefined;
  private wakeUp: (() => void) | undefined;

  constructor(
    private readonly task: PollingTask,
    private readonly settings: PollingLoopSettings,
    private readonly logger: LoggerService,
  ) {}

  get isRunning(): boolean {
    return this.running;
  }

  start(): void {
    if (this.running) {
      return;
    }

    this.running = true;

    this.pollingLoop = this.run();
  }

  async stop(): Promise<void> {
    this.running = false;
    this.wakeUp?.();

    await this.pollingLoop;

    this.pollingLoop = undefined;
  }

  async onModuleDestroy(): Promise<void> {
    await this.stop();
  }

  private async run(): Promise<void> {
    while (this.running) {
      const pauseMilliseconds = await this.runOnce();

      if (pauseMilliseconds > 0) {
        await this.pause(pauseMilliseconds);
      }
    }
  }

  private async runOnce(): Promise<number> {
    try {
      const didWork = await this.task();

      return didWork ? 0 : this.settings.idlePauseMilliseconds;
    } catch (error) {
      this.logger.error(
        `${this.settings.name} failed: ${String(error)}`,
        PollingLoop.name,
      );

      return this.settings.failurePauseMilliseconds;
    }
  }

  private async pause(milliseconds: number): Promise<void> {
    if (!this.running) {
      return;
    }

    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, milliseconds);

      this.wakeUp = () => {
        clearTimeout(timer);
        resolve();
      };
    });

    this.wakeUp = undefined;
  }
}
