import { register } from "node:module";

register(new URL("./stub-loader.mjs", import.meta.url));
