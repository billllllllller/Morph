import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { AppShell } from "@web/components/AppShell";
import { AgentIntegrationPage } from "@web/pages/AgentIntegrationPage";
import { CapabilitiesPage } from "@web/pages/CapabilitiesPage";
import { DashboardPage } from "@web/pages/DashboardPage";
import { RuntimePage } from "@web/pages/RuntimePage";
import { WorkflowStudioPage } from "@web/pages/WorkflowStudioPage";

export function App() {
  return (
    <BrowserRouter>
      <AppShell>
        <Routes>
          <Route path="/" element={<DashboardPage />} />
          <Route path="/capabilities" element={<CapabilitiesPage />} />
          <Route path="/workflows" element={<WorkflowStudioPage />} />
          <Route path="/runtime" element={<RuntimePage />} />
          <Route path="/agent-integration" element={<AgentIntegrationPage />} />
          <Route path="*" element={<Navigate replace to="/" />} />
        </Routes>
      </AppShell>
    </BrowserRouter>
  );
}

