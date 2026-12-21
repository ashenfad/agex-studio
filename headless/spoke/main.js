import { mount } from "svelte";
import SpokePage from "./SpokePage.svelte";

if (import.meta.env.DEV && location.hostname === "127.0.0.1") {
    mount(SpokePage, { target: document.querySelector("main") });
} else {
    document.querySelector("main").textContent = "Use the development server on 127.0.0.1.";
}
