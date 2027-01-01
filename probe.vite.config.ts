import config from "./electron.vite.config";

// What the app itself runs: without the page a server sends.
export default { ...config, renderer: undefined };
