import { createBrowserRouter, Navigate } from "react-router";
import { AppShell } from "./AppShell";
import { DocumentDetailPage } from "./routes/DocumentDetailPage";
import { DocumentsPage } from "./routes/DocumentsPage";
import { NotFoundPage } from "./routes/NotFoundPage";
import { RouteError } from "./routes/RouteError";

export const router = createBrowserRouter([
  {
    element: <AppShell />,
    errorElement: <RouteError />,
    children: [
      { index: true, element: <Navigate to="/documents" replace /> },
      { path: "documents", element: <DocumentsPage /> },
      { path: "documents/:id", element: <DocumentDetailPage /> },
      { path: "*", element: <NotFoundPage /> },
    ],
  },
]);
