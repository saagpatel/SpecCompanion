import { BrowserRouter, Routes, Route, Link } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppLayout } from "./components/layout/AppLayout";
import { ErrorBoundary } from "./components/layout/ErrorBoundary";
import { Dashboard } from "./pages/Dashboard";
import { lazy, Suspense } from "react";
import type { ReactNode } from "react";

// Pages other than the start page load on demand, so the start page does not
// download and parse the chart and syntax-highlighting libraries.
const Settings = lazy(() => import("./pages/Settings").then((m) => ({ default: m.Settings })));
const ProjectView = lazy(() =>
  import("./pages/ProjectView").then((m) => ({ default: m.ProjectView })),
);
const SpecView = lazy(() => import("./pages/SpecView").then((m) => ({ default: m.SpecView })));
const TestGeneration = lazy(() =>
  import("./pages/TestGeneration").then((m) => ({ default: m.TestGeneration })),
);
const TestExecution = lazy(() =>
  import("./pages/TestExecution").then((m) => ({ default: m.TestExecution })),
);
const Reports = lazy(() => import("./pages/Reports").then((m) => ({ default: m.Reports })));
const ResearchExchange = lazy(() =>
  import("./pages/ResearchExchange").then((m) => ({ default: m.ResearchExchange })),
);

function Lazy({ children }: { children: ReactNode }) {
  return <Suspense fallback={<p className="text-text-muted">Loading...</p>}>{children}</Suspense>;
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      staleTime: 30_000,
      refetchOnWindowFocus: false,
    },
  },
});

function App() {
  return (
    <ErrorBoundary queryClient={queryClient}>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <Routes>
            <Route element={<AppLayout />}>
              <Route path="/" element={<Dashboard />} />
              <Route
                path="/settings"
                element={
                  <Lazy>
                    <Settings />
                  </Lazy>
                }
              />
              <Route
                path="/research"
                element={
                  <Lazy>
                    <ResearchExchange />
                  </Lazy>
                }
              />
              <Route
                path="/project/:projectId"
                element={
                  <Lazy>
                    <ProjectView />
                  </Lazy>
                }
              />
              <Route
                path="/project/:projectId/spec/:specId"
                element={
                  <Lazy>
                    <SpecView />
                  </Lazy>
                }
              />
              <Route
                path="/project/:projectId/generate"
                element={
                  <Lazy>
                    <TestGeneration />
                  </Lazy>
                }
              />
              <Route
                path="/project/:projectId/execute"
                element={
                  <Lazy>
                    <TestExecution />
                  </Lazy>
                }
              />
              <Route
                path="/project/:projectId/reports"
                element={
                  <Lazy>
                    <Reports />
                  </Lazy>
                }
              />
              {import.meta.env.DEV && (
                <Route path="/__error-boundary" element={<ErrorBoundaryProbe />} />
              )}
              <Route
                path="*"
                element={
                  <div className="py-16 text-center">
                    <h2 className="mb-2 text-2xl font-bold">Page Not Found</h2>
                    <p className="text-text-muted mb-4">
                      The page you're looking for doesn't exist.
                    </p>
                    <Link to="/" className="text-primary-light hover:underline">
                      Back to Dashboard
                    </Link>
                  </div>
                }
              />
            </Route>
          </Routes>
        </BrowserRouter>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}

function ErrorBoundaryProbe() {
  throw new Error("SpecCompanion error-boundary test probe");
  return null;
}

export default App;
