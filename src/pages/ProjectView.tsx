import { useState } from "react";
import { useParams, Link, useNavigate } from "react-router-dom";
import { useProject, useDeleteProject } from "../hooks/useProjects";
import { useSpecs, useDeleteSpec } from "../hooks/useSpecs";
import { SpecUploader } from "../components/spec/SpecUploader";

export function ProjectView() {
  const { projectId } = useParams<{ projectId: string }>();
  const navigate = useNavigate();
  const { data: project, isLoading } = useProject(projectId);
  const { data: specs, isError: specsError } = useSpecs(projectId);
  const deleteProject = useDeleteProject();
  const deleteSpec = useDeleteSpec(projectId ?? "");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmDeleteSpecId, setConfirmDeleteSpecId] = useState<string | null>(null);

  if (isLoading) return <p className="text-text-muted">Loading...</p>;
  if (!project) return <p className="text-text-muted">Project not found.</p>;

  const handleDeleteProject = () => {
    deleteProject.mutate(project.id, {
      onSuccess: () => navigate("/"),
    });
  };

  return (
    <div>
      {/* Header */}
      <div className="mb-6 flex items-start justify-between">
        <div>
          <div className="text-text-muted mb-1 flex items-center gap-2 text-sm">
            <Link to="/" className="hover:text-text transition-colors">
              Dashboard
            </Link>
            <span>/</span>
            <span className="text-text">{project.name}</span>
          </div>
          <h2 className="text-2xl font-bold">{project.name}</h2>
          <p className="text-text-muted mt-1 text-sm">{project.codebase_path}</p>
        </div>
        <div className="flex gap-2">
          <Link
            to={`/project/${projectId}/generate`}
            className="bg-primary hover:bg-primary-dark rounded-lg px-4 py-2 text-sm text-white transition-colors"
          >
            Generate Tests
          </Link>
          <Link
            to={`/project/${projectId}/execute`}
            className="bg-surface border-border text-text hover:bg-surface-hover rounded-lg border px-4 py-2 text-sm transition-colors"
          >
            Run Tests
          </Link>
          <Link
            to={`/project/${projectId}/reports`}
            className="bg-surface border-border text-text hover:bg-surface-hover rounded-lg border px-4 py-2 text-sm transition-colors"
          >
            Reports
          </Link>
          {confirmDelete ? (
            <div className="flex items-center gap-2">
              <span className="text-danger text-xs">Are you sure?</span>
              <button
                onClick={handleDeleteProject}
                disabled={deleteProject.isPending}
                className="bg-danger-dark rounded-lg px-3 py-1.5 text-xs text-white transition hover:brightness-90 disabled:opacity-50"
              >
                {deleteProject.isPending ? "Deleting..." : "Yes, delete"}
              </button>
              <button
                onClick={() => setConfirmDelete(false)}
                className="text-text-muted hover:text-text px-3 py-1.5 text-xs transition-colors"
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              onClick={() => setConfirmDelete(true)}
              className="text-danger hover:bg-danger/10 rounded-lg px-3 py-2 text-sm transition-colors"
            >
              Delete
            </button>
          )}
        </div>
      </div>

      {/* Stats */}
      <div className="mb-6 grid grid-cols-3 gap-4">
        <div className="border-border bg-surface-alt rounded-xl border p-4">
          <p className="text-text-muted text-xs">Specs</p>
          <p className="mt-1 text-2xl font-bold">{project.spec_count}</p>
        </div>
        <div className="border-border bg-surface-alt rounded-xl border p-4">
          <p className="text-text-muted text-xs">Coverage</p>
          <p className="mt-1 text-2xl font-bold">
            {project.coverage_percent != null ? `${project.coverage_percent.toFixed(0)}%` : "--"}
          </p>
        </div>
        <div className="border-border bg-surface-alt rounded-xl border p-4">
          <p className="text-text-muted text-xs">Last Run</p>
          <p className="mt-2 text-sm font-medium">
            {project.last_run_at ? new Date(project.last_run_at).toLocaleDateString() : "Never"}
          </p>
        </div>
      </div>

      {/* Specs */}
      {(specsError || deleteSpec.isError) && (
        <div className="border-danger/30 bg-danger/5 text-danger mb-4 rounded-lg border p-4 text-sm">
          {deleteSpec.isError ? "Failed to delete spec." : "Failed to load specifications."}
        </div>
      )}

      <div className="mb-4 flex items-center justify-between">
        <h3 className="text-lg font-semibold">Specifications</h3>
        <SpecUploader projectId={projectId!} />
      </div>

      {specs && specs.length > 0 ? (
        <div className="space-y-2">
          {specs.map((spec) => (
            <div
              key={spec.id}
              className="border-border bg-surface-alt flex items-center justify-between rounded-lg border p-4"
            >
              <Link
                to={`/project/${projectId}/spec/${spec.id}`}
                className="text-text hover:text-primary-light text-sm font-medium transition-colors"
              >
                {spec.filename}
              </Link>
              <div className="flex items-center gap-3">
                <span className="text-text-muted text-xs">
                  {spec.parsed_at ? "Parsed" : "Not parsed"}
                </span>
                {confirmDeleteSpecId === spec.id ? (
                  <div className="flex items-center gap-2">
                    <span className="text-danger text-xs">Delete?</span>
                    <button
                      onClick={() => {
                        deleteSpec.mutate(spec.id);
                        setConfirmDeleteSpecId(null);
                      }}
                      className="text-danger hover:text-danger/80 text-xs font-medium transition-colors"
                    >
                      Yes
                    </button>
                    <button
                      onClick={() => setConfirmDeleteSpecId(null)}
                      className="text-text-muted hover:text-text text-xs transition-colors"
                    >
                      No
                    </button>
                  </div>
                ) : (
                  <button
                    onClick={() => setConfirmDeleteSpecId(spec.id)}
                    className="text-danger hover:text-danger/80 text-xs transition-colors"
                  >
                    Delete
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="border-border bg-surface-alt rounded-xl border p-8 text-center">
          <p className="text-text-muted">No specs uploaded yet.</p>
        </div>
      )}
    </div>
  );
}
