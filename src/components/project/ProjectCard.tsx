import { Link } from "react-router-dom";
import type { ProjectWithStats } from "../../lib/types";

interface Props {
  project: ProjectWithStats;
}

export function ProjectCard({ project }: Props) {
  const coverage = project.coverage_percent;

  return (
    <Link
      to={`/project/${project.id}`}
      className="border-border bg-surface-alt hover:bg-surface-hover block rounded-xl border p-5 transition-colors"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-text font-semibold break-words">{project.name}</h3>
          {/* Right-to-left on the outside puts the ellipsis at the start, so the folder name stays
              readable. The inner <bdi> keeps the path itself in its normal order. */}
          <p
            dir="rtl"
            title={project.codebase_path}
            className="text-text-muted mt-1 truncate text-left text-xs"
          >
            <bdi dir="ltr">{project.codebase_path}</bdi>
          </p>
        </div>
        {coverage != null && (
          <div
            className={`rounded px-2 py-0.5 text-sm font-medium ${
              coverage >= 80
                ? "bg-success/20 text-success"
                : coverage >= 50
                  ? "bg-warning/20 text-warning"
                  : "bg-danger/20 text-danger"
            }`}
          >
            {coverage.toFixed(0)}%
          </div>
        )}
      </div>
      <div className="text-text-muted mt-3 flex gap-4 text-xs">
        <span>
          {project.spec_count} spec{project.spec_count !== 1 ? "s" : ""}
        </span>
        {project.last_run_at && (
          <span>Last run: {new Date(project.last_run_at).toLocaleDateString()}</span>
        )}
      </div>
    </Link>
  );
}
