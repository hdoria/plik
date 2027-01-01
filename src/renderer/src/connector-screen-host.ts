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
  CardNews,
  OpenedScreen,
  ScreenAnswer,
  ScreenId,
  ScreenMessage,
  ScreenResult,
} from "../../shared/connector-screen";

const WINDOW_MS = 10_000;

export interface ScreenHostOptions {
  ask: (tool: string, args: Record<string, unknown>) => Promise<ScreenAnswer>;
  // What our own words in the page say of it. Whether it is that somebody went
  // there and did something.
  card: (news: CardNews) => boolean;
  // How the request a page left ended, in our words.
  decided: (approval: string) => Promise<ScreenResult>;
  // It sent more than a card may, and hears nothing more.
  flooded: () => void;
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
  // What it last asked for was not made: it asks for nothing else until
  // somebody touches it or answers its form again.
  private held = false;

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
    const message =
      this.heard.length > SCREEN_LIMITS.messages
        ? { kind: "heavy" as const }
        : screenMessage(data);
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
      case "card": {
        if (message.key === this.o.opened.key) {
          this.held = !this.o.card(message.news) && this.held;
        }
        return;
      }
      case "heavy": {
        this.end();
        this.o.flooded();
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
    if (
      this.held ||
      this.now >= SCREEN_LIMITS.atOnce ||
      this.calls >= SCREEN_LIMITS.calls
    ) {
      this.say(screenRefusal(id));
      return;
    }
    this.now += 1;
    this.calls += 1;
    let result: ScreenResult;
    try {
      const answer = await this.o.ask(tool, args);
      if ("approval" in answer) {
        result = await this.o.decided(answer.approval);
        this.held = result.isError === true;
      } else {
        ({ result } = answer);
      }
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
