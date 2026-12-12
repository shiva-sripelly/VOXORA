import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, RouterProvider } from "react-router";
import "@fontsource-variable/inter/wght.css";
import "@fontsource-variable/manrope/wght.css";
import "./styles/globals.css";
import { App } from "./app/app";
import { createSession } from "./features/session/session";

const root = document.getElementById("root");
if (!root) throw new Error("Missing application root.");

const router = createBrowserRouter([
  {
    path: "*",
    element: (
      <App
        session={createSession()}
        platformSession={createSession(undefined, undefined, "platform")}
      />
    ),
  },
]);
createRoot(root).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
