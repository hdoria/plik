// What the window does with what a service's own page says from its frame
// (components/ConnectorScreen.tsx). The page is somebody else's program: it is
// heard only as screenMessage reads it, within limits that close it, and it
// decides nothing. What it asks for goes to the server, and a change waits for
// the person's yes on a card of ours, which it can't see, reach or cover.
import {
  screenAnswer,
  screenMessage,
  screenOpening,
  screenRefusal,
  screenSaid,
  screenTheme,
  screenWelcome,
  SCREEN_LIMITS,
} from "../../shared/connector-screen";
import type {
  OpenedScreen,
  ScreenAnswer,
  ScreenId,
  ScreenMessage,
  ScreenResult,
} from "../../shared/connector-screen";

const WINDOW_MS = 10_000;

export interface ScreenHostOptions {
  ask: (tool: string, args: Record<string, unknown>) => Promise<ScreenAnswer>;
  // How the request a page left ended, in our words.
  decided: (approval: string) => Promise<ScreenResult>;
  // It sent more than a card may, and hears nothing more.
  flooded: () => void;
  // Escape in the page: the way back to the conversation.
  leave: () => void;
  opened: OpenedScreen;
  // To the page: nobody else is in its frame.
  say: (message: unknown) => void;
  size: (height: number) => void;
  welcome: () => { dark: boolean; locale: string; product: string };
  // Why a call got no answer of the service's.
  why: (error: unknown) => string;
}

export class ScreenHost {
  private readonly o: ScreenHostOptions;
  private heard: number[] = [];
  private calls = 0;
  private now = 0;
  private ready = false;
  private over = false;

  constructor(o: ScreenHostOptions) {
    this.o = o;
  }

  // Nothing is heard or said from here on, an answer on its way included.
  end(): void {
    this.over = true;
  }

  theme(dark: boolean): void {
    if (this.ready) {
      this.say(screenTheme(dark));
    }
  }

  hear(data: unknown, now = Date.now()): void {
    if (this.over) {
      return;
    }
    this.heard = [...this.heard.filter((at) => now - at < WINDOW_MS), now];
    if (this.heard.length > SCREEN_LIMITS.messages) {
      this.end();
      this.o.flooded();
      return;
    }
    const message = screenMessage(data);
    if (message !== undefined) {
      this.take(message);
    }
  }

  private take(message: ScreenMessage): void {
    switch (message.kind) {
      case "initialize": {
        this.say(screenWelcome(message.id, this.o.welcome()));
        return;
      }
      case "ready": {
        // Once: what it opened with is never told again.
        if (!this.ready) {
          this.ready = true;
          for (const told of screenOpening(this.o.opened)) {
            this.say(told);
          }
        }
        return;
      }
      case "ping": {
        this.say(screenAnswer(message.id, {}));
        return;
      }
      case "display": {
        this.say(screenAnswer(message.id, { mode: "inline" }));
        return;
      }
      case "size": {
        this.o.size(message.height);
        return;
      }
      case "leave": {
        this.o.leave();
        return;
      }
      case "call": {
        void this.call(message.id, message.tool, message.arguments);
        return;
      }
      case "unknown": {
        this.say(screenRefusal(message.id));
        return;
      }
      default: {
        message satisfies never;
      }
    }
  }

  private async call(
    id: ScreenId,
    tool: string,
    args: Record<string, unknown>
  ): Promise<void> {
    if (this.now >= SCREEN_LIMITS.atOnce || this.calls >= SCREEN_LIMITS.calls) {
      this.say(screenRefusal(id));
      return;
    }
    this.now += 1;
    this.calls += 1;
    let result: ScreenResult;
    try {
      const answer = await this.o.ask(tool, args);
      result =
        "approval" in answer
          ? await this.o.decided(answer.approval)
          : answer.result;
    } catch (error) {
      result = screenSaid(this.o.why(error), true);
    }
    this.now -= 1;
    this.say(screenAnswer(id, result));
  }

  private say(message: unknown): void {
    if (!this.over) {
      this.o.say(message);
    }
  }
}
