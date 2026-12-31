// In place of Playwright (config.ts): what test/helpers/lost-requests.ts asks of
// it, and pages that lose whatever they ask for.
export const SECRET = "fixture-secret-0123456789abcdef";
export const INVITE = `http://127.0.0.1:4000/?invite=${SECRET}`;

type Listener = (what: unknown) => void;
const events = (): {
  emit: (name: string, what: unknown) => void;
  on: (name: string, listener: Listener) => void;
} => {
  const heard: { listener: Listener; name: string }[] = [];
  return {
    emit: (name, what) => {
      for (const one of heard) {
        if (one.name === name) {
          one.listener(what);
        }
      }
    },
    on: (name, listener) => {
      heard.push({ listener, name });
    },
  };
};

const pageOf = (context: ReturnType<typeof events>) => {
  let address = "about:blank";
  let closed = false;
  let text = "";
  const page = {
    close: () => {
      closed = true;
    },
    // What lost-requests.ts reads of a page, and somebody's name with it.
    evaluate: () => {
      if (closed) {
        throw new Error("Target page, context or browser has been closed");
      }
      return { opening: false, texts: [text, SECRET] };
    },
    goto: async (url: string) => {
      const errorText = "net::ERR_NETWORK_CHANGED";
      address = url;
      context.emit("requestfailed", {
        failure: () => ({ errorText }),
        frame: () => ({ page: () => page }),
        method: () => "GET",
        postData: () => null,
        url: () => url,
      });
      return await Promise.reject(new Error(`page.goto: ${errorText}`));
    },
    isClosed: () => closed,
    setContent: (html: string) => {
      text = html;
    },
    url: () => address,
  };
  return page;
};

const launch = async () => {
  const { emit, on } = events();
  const pages: ReturnType<typeof pageOf>[] = [];
  const browser = {
    close: () => {
      for (const page of pages) {
        page.close();
      }
    },
    newPage: () => {
      const context = events();
      emit("context", { ...context, pages: () => [] });
      const page = pageOf(context);
      pages.push(page);
      context.emit("page", page);
      return page;
    },
    on,
  };
  return await Promise.resolve(browser);
};

export const chromium = { launch };
export const _electron = { launch };
