import { registerLocalReview } from "./app/local-review";
import { reviewScene } from "./review/scenes";

// This entry runs before hydration. Only explicit loopback development
// previews use the sandboxed adapters, including the first dealer request.
if (process.env.NODE_ENV === "development") {
  const scene = reviewScene(window.location);
  if (scene) {
    registerLocalReview(import("./review/session").then(module => module.createSession(scene)));
  }
}
