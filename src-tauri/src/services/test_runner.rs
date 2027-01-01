use crate::errors::AppError;
use crate::models::test::ExecutionControls;
use crate::utils::lowercase_hex;
use sha2::{Digest, Sha256};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};
use wait_timeout::ChildExt;

const DEFAULT_TIMEOUT: Duration = Duration::from_secs(60);
const DEFAULT_OUTPUT_LIMIT: usize = 256 * 1024;

#[derive(Debug, Clone)]
pub struct ExecutionResult {
    pub status: String,
    pub execution_time_ms: i64,
    pub stdout: String,
    pub stderr: String,
    pub execution_controls: ExecutionControls,
}

#[derive(Debug, Clone)]
pub struct PythonEnvironmentAttestation {
    pub root: String,
    pub interpreter: String,
    pub fingerprint: String,
}

#[derive(Debug, Clone, Copy)]
pub struct RunnerConfig {
    pub timeout: Duration,
    pub output_limit: usize,
}

impl Default for RunnerConfig {
    fn default() -> Self {
        Self {
            timeout: DEFAULT_TIMEOUT,
            output_limit: DEFAULT_OUTPUT_LIMIT,
        }
    }
}

pub fn run_jest_test(test_file: &str, working_dir: &str) -> Result<ExecutionResult, AppError> {
    run_jest_test_with_config(test_file, working_dir, RunnerConfig::default())
}

#[cfg(test)]
pub fn run_pytest_test_with_environment(
    test_file: &str,
    working_dir: &str,
    environment_root: Option<&str>,
) -> Result<ExecutionResult, AppError> {
    run_pytest_test_with_runtime_config(
        test_file,
        working_dir,
        environment_root,
        None,
        None,
        RunnerConfig::default(),
    )
}

pub fn run_pytest_test_with_attested_environment(
    test_file: &str,
    working_dir: &str,
    environment_root: Option<&str>,
    expected_fingerprint: Option<&str>,
    capability_profile: Option<&str>,
) -> Result<ExecutionResult, AppError> {
    run_pytest_test_with_runtime_config(
        test_file,
        working_dir,
        environment_root,
        expected_fingerprint,
        capability_profile,
        RunnerConfig::default(),
    )
}

pub fn run_vitest_test(test_file: &str, working_dir: &str) -> Result<ExecutionResult, AppError> {
    run_vitest_test_with_config(test_file, working_dir, RunnerConfig::default())
}

#[cfg(test)]
pub fn run_unittest_test(test_file: &str, working_dir: &str) -> Result<ExecutionResult, AppError> {
    run_unittest_test_with_config(test_file, working_dir, RunnerConfig::default())
}

#[cfg(test)]
pub fn run_unittest_test_with_environment(
    test_file: &str,
    working_dir: &str,
    environment_root: Option<&str>,
) -> Result<ExecutionResult, AppError> {
    run_unittest_test_with_runtime_config(
        test_file,
        working_dir,
        environment_root,
        None,
        None,
        RunnerConfig::default(),
    )
}

pub fn run_unittest_test_with_attested_environment(
    test_file: &str,
    working_dir: &str,
    environment_root: Option<&str>,
    expected_fingerprint: Option<&str>,
    capability_profile: Option<&str>,
) -> Result<ExecutionResult, AppError> {
    run_unittest_test_with_runtime_config(
        test_file,
        working_dir,
        environment_root,
        expected_fingerprint,
        capability_profile,
        RunnerConfig::default(),
    )
}

pub fn run_jest_test_with_config(
    test_file: &str,
    working_dir: &str,
    config: RunnerConfig,
) -> Result<ExecutionResult, AppError> {
    let paths = validate_execution_paths(test_file, working_dir)?;
    if !matches!(
        paths.test.extension().and_then(|value| value.to_str()),
        Some("js" | "jsx" | "ts" | "tsx")
    ) {
        return Ok(blocked(
            "Jest execution requires a JavaScript or TypeScript test file",
        ));
    }
    let runner = paths.root.join("node_modules/.bin/jest");
    if !runner.exists() {
        return Ok(runtime_unavailable(
            "Local Jest was not found at node_modules/.bin/jest",
        ));
    }
    let runner = std::fs::canonicalize(&runner)?;
    if !runner.starts_with(paths.root.join("node_modules")) {
        return Ok(blocked("The Jest executable resolves outside this project"));
    }
    let mut command = Command::new(&runner);
    command
        .args([
            "--runTestsByPath",
            paths.test.to_string_lossy().as_ref(),
            "--coverage=false",
            "--verbose",
        ])
        .env(
            "PATH",
            safe_path(&paths.root, Some(runner.parent().unwrap_or(&paths.root))),
        )
        .env("NO_COLOR", "1");
    spawn_bounded(command, &paths.root, config, "Jest")
}

fn run_pytest_test_with_runtime_config(
    test_file: &str,
    working_dir: &str,
    environment_root: Option<&str>,
    expected_fingerprint: Option<&str>,
    capability_profile: Option<&str>,
    config: RunnerConfig,
) -> Result<ExecutionResult, AppError> {
    let paths = validate_execution_paths(test_file, working_dir)?;
    if paths.test.extension().and_then(|value| value.to_str()) != Some("py") {
        return Ok(blocked("PyTest execution requires a Python test file"));
    }
    let python = match resolve_python(&paths.root, environment_root, expected_fingerprint) {
        Ok(python) => python,
        Err(message) => return Ok(runtime_unavailable(&message)),
    };
    let Some(python) = python else {
        return Ok(runtime_unavailable(PYTHON_MISSING));
    };
    let args = vec![
        "-m".into(),
        "pytest".into(),
        "-v".into(),
        "--".into(),
        paths.test.to_string_lossy().into_owned(),
    ];
    let mut run = python_command(&python, &args, &paths.root, capability_profile)?;
    run.command
        .env("PATH", safe_path(&paths.root, None))
        .env("PYTHONNOUSERSITE", "1")
        .env("PYTHONDONTWRITEBYTECODE", "1")
        .env("NO_COLOR", "1");
    run.execute(&paths.root, config, "PyTest")
}

pub fn run_vitest_test_with_config(
    test_file: &str,
    working_dir: &str,
    config: RunnerConfig,
) -> Result<ExecutionResult, AppError> {
    let paths = validate_execution_paths(test_file, working_dir)?;
    if !matches!(
        paths.test.extension().and_then(|value| value.to_str()),
        Some("js" | "jsx" | "ts" | "tsx")
    ) {
        return Ok(blocked(
            "Vitest execution requires a JavaScript or TypeScript test file",
        ));
    }
    let runner = paths.root.join("node_modules/.bin/vitest");
    if !runner.exists() {
        return Ok(runtime_unavailable(
            "Local Vitest was not found at node_modules/.bin/vitest",
        ));
    }
    let runner = std::fs::canonicalize(&runner)?;
    if !runner.starts_with(paths.root.join("node_modules")) {
        return Ok(blocked(
            "The Vitest executable resolves outside this project",
        ));
    }
    let mut command = Command::new(&runner);
    command
        .args([
            "run",
            paths.test.to_string_lossy().as_ref(),
            "--reporter=verbose",
        ])
        .env(
            "PATH",
            safe_path(&paths.root, Some(runner.parent().unwrap_or(&paths.root))),
        )
        .env("NO_COLOR", "1")
        .env("CI", "1");
    spawn_bounded(command, &paths.root, config, "Vitest")
}

#[cfg(test)]
pub fn run_unittest_test_with_config(
    test_file: &str,
    working_dir: &str,
    config: RunnerConfig,
) -> Result<ExecutionResult, AppError> {
    run_unittest_test_with_runtime_config(test_file, working_dir, None, None, None, config)
}

fn run_unittest_test_with_runtime_config(
    test_file: &str,
    working_dir: &str,
    environment_root: Option<&str>,
    expected_fingerprint: Option<&str>,
    capability_profile: Option<&str>,
    config: RunnerConfig,
) -> Result<ExecutionResult, AppError> {
    let paths = validate_execution_paths(test_file, working_dir)?;
    if paths.test.extension().and_then(|value| value.to_str()) != Some("py") {
        return Ok(blocked("unittest execution requires a Python test file"));
    }
    let python = match resolve_python(&paths.root, environment_root, expected_fingerprint) {
        Ok(python) => python,
        Err(message) => return Ok(runtime_unavailable(&message)),
    };
    let Some(python) = python else {
        return Ok(runtime_unavailable(PYTHON_MISSING));
    };
    let python_path =
        std::env::join_paths([paths.root.join("src"), paths.root.clone()]).unwrap_or_default();
    let args = vec![
        "-m".into(),
        "unittest".into(),
        "-v".into(),
        paths.test.to_string_lossy().into_owned(),
    ];
    let mut run = python_command(&python, &args, &paths.root, capability_profile)?;
    run.command
        .env("PATH", safe_path(&paths.root, None))
        .env("PYTHONPATH", python_path)
        .env("PYTHONNOUSERSITE", "1")
        .env("PYTHONDONTWRITEBYTECODE", "1")
        .env("NO_COLOR", "1");
    run.execute(&paths.root, config, "unittest")
}

struct PythonCommand {
    command: Command,
    controls: ExecutionControls,
    #[cfg(target_os = "macos")]
    _temp_dir: Option<RunTempDir>,
}

impl PythonCommand {
    fn execute(
        self,
        root: &Path,
        config: RunnerConfig,
        name: &str,
    ) -> Result<ExecutionResult, AppError> {
        let mut result = spawn_bounded(self.command, root, config, name)?;
        result.execution_controls = self.controls;
        Ok(result)
    }
}

#[cfg(target_os = "macos")]
struct RunTempDir(PathBuf);

#[cfg(target_os = "macos")]
impl RunTempDir {
    fn new(project_root: &Path) -> Result<Self, AppError> {
        use std::os::unix::fs::DirBuilderExt;
        let parent = std::fs::canonicalize(std::env::temp_dir())?;
        if parent.starts_with(project_root) {
            return Err(AppError::InvalidInput(
                "Isolated runner needs a temporary directory outside the project".into(),
            ));
        }
        let path = parent.join(format!("spec-python-{}", uuid::Uuid::new_v4()));
        std::fs::DirBuilder::new().mode(0o700).create(&path)?;
        Ok(Self(path))
    }
}

#[cfg(target_os = "macos")]
impl Drop for RunTempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn python_command(
    python: &Path,
    args: &[String],
    _project_root: &Path,
    profile: Option<&str>,
) -> Result<PythonCommand, AppError> {
    if profile != Some("macos_isolated") {
        let mut command = Command::new(python);
        command.args(args);
        return Ok(PythonCommand {
            command,
            controls: ExecutionControls {
                platform: std::env::consts::OS.into(),
                isolation_backend: "none".into(),
                profile: "bounded".into(),
                timeout: "applied".into(),
                output_limit: "applied".into(),
                process_tree_kill: "applied".into(),
                network: "not_enforced".into(),
                filesystem_write: "not_enforced".into(),
                child_process: "not_enforced".into(),
            },
            #[cfg(target_os = "macos")]
            _temp_dir: None,
        });
    }
    #[cfg(not(target_os = "macos"))]
    return Err(AppError::InvalidInput(
        "macOS isolated execution is unavailable on this platform".into(),
    ));
    #[cfg(target_os = "macos")]
    {
        let temp = RunTempDir::new(_project_root)?;
        let policy = r#"(version 1)(allow default)(deny network*)(deny file-write*)(allow file-write* (subpath (param "RUN_TMP")))(allow file-write-data (literal "/dev/null"))"#;
        let mut binding = std::ffi::OsString::from("RUN_TMP=");
        binding.push(&temp.0);
        let mut command = Command::new("/usr/bin/sandbox-exec");
        command
            .arg("-D")
            .arg(binding)
            .args(["-p", policy])
            .arg(python)
            .args(args)
            .env("TMPDIR", &temp.0)
            .env("TEMP", &temp.0)
            .env("TMP", &temp.0);
        let controls = ExecutionControls {
            platform: "macos".into(),
            isolation_backend: "sandbox-exec".into(),
            profile: "macos_isolated".into(),
            timeout: "applied".into(),
            output_limit: "applied".into(),
            process_tree_kill: "applied".into(),
            network: "denied".into(),
            filesystem_write: format!("denied_except:{},/dev/null", temp.0.display()),
            child_process: "not_enforced".into(),
        };
        Ok(PythonCommand {
            command,
            controls,
            _temp_dir: Some(temp),
        })
    }
}

#[derive(Debug)]
struct ValidatedPaths {
    root: PathBuf,
    test: PathBuf,
}

fn validate_execution_paths(
    test_file: &str,
    working_dir: &str,
) -> Result<ValidatedPaths, AppError> {
    let root = std::fs::canonicalize(working_dir).map_err(AppError::Io)?;
    if !root.is_dir() {
        return Err(AppError::InvalidInput(
            "Test working directory is not a directory".into(),
        ));
    }
    let test = std::fs::canonicalize(test_file).map_err(AppError::Io)?;
    if !test.is_file() {
        return Err(AppError::InvalidInput("Test path is not a file".into()));
    }
    let app_temp = std::env::temp_dir().join("spec-companion-tests");
    let temp_root = app_temp
        .exists()
        .then(|| std::fs::canonicalize(&app_temp))
        .transpose()?;
    let contained = test.starts_with(&root)
        || temp_root
            .as_ref()
            .is_some_and(|allowed| test.starts_with(allowed));
    if !contained {
        return Err(AppError::InvalidInput(
            "Test path is outside the target project and SpecCompanion temporary directory".into(),
        ));
    }
    Ok(ValidatedPaths { root, test })
}

fn spawn_bounded(
    mut command: Command,
    working_dir: &Path,
    config: RunnerConfig,
    runner_name: &str,
) -> Result<ExecutionResult, AppError> {
    let start = Instant::now();
    command
        .current_dir(working_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    configure_process_group(&mut command);
    let child = match command.spawn() {
        Ok(child) => child,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(runtime_unavailable(&format!(
                "{runner_name} runtime is unavailable"
            )));
        }
        Err(error) => return Err(AppError::Io(error)),
    };
    Ok(wait_bounded(child, config, start))
}

fn wait_bounded(mut child: Child, config: RunnerConfig, start: Instant) -> ExecutionResult {
    let stdout = child
        .stdout
        .take()
        .map(|stream| std::thread::spawn(move || read_limited(stream, config.output_limit)));
    let stderr = child
        .stderr
        .take()
        .map(|stream| std::thread::spawn(move || read_limited(stream, config.output_limit)));

    let wait = child.wait_timeout(config.timeout);
    let mut status = match wait {
        Ok(Some(status)) => {
            if status.success() {
                "passed".to_string()
            } else {
                "failed".to_string()
            }
        }
        Ok(None) => {
            terminate_process_tree(&mut child);
            let _ = child.wait();
            "timed_out".to_string()
        }
        Err(_) => {
            terminate_process_tree(&mut child);
            let _ = child.wait();
            "error".to_string()
        }
    };
    let (stdout, stdout_truncated) = join_output(stdout);
    let (mut stderr, stderr_truncated) = join_output(stderr);
    status = normalize_runtime_failure(status, &stderr);
    if status == "timed_out" {
        if !stderr.is_empty() {
            stderr.push('\n');
        }
        stderr.push_str(&format!(
            "Test timed out after {} ms",
            config.timeout.as_millis()
        ));
    }
    if stdout_truncated || stderr_truncated {
        if !stderr.is_empty() {
            stderr.push('\n');
        }
        stderr.push_str(&format!(
            "Output truncated at {} bytes per stream",
            config.output_limit
        ));
    }
    ExecutionResult {
        status,
        execution_time_ms: start.elapsed().as_millis() as i64,
        stdout,
        stderr,
        execution_controls: ExecutionControls::default(),
    }
}

fn normalize_runtime_failure(status: String, stderr: &str) -> String {
    if status == "failed"
        && (stderr.contains("No module named pytest")
            || stderr.contains("No module named 'pytest'"))
    {
        "runtime_unavailable".into()
    } else {
        status
    }
}

fn read_limited<R: Read>(mut stream: R, limit: usize) -> (Vec<u8>, bool) {
    let mut kept = Vec::with_capacity(limit.min(8192));
    let mut chunk = [0u8; 8192];
    let mut truncated = false;
    loop {
        let count = match stream.read(&mut chunk) {
            Ok(0) | Err(_) => break,
            Ok(count) => count,
        };
        let remaining = limit.saturating_sub(kept.len());
        kept.extend_from_slice(&chunk[..count.min(remaining)]);
        if count > remaining {
            truncated = true;
        }
    }
    (kept, truncated)
}

fn join_output(handle: Option<std::thread::JoinHandle<(Vec<u8>, bool)>>) -> (String, bool) {
    let (bytes, truncated) = handle
        .and_then(|handle| handle.join().ok())
        .unwrap_or_default();
    (String::from_utf8_lossy(&bytes).into_owned(), truncated)
}

fn find_allowed_python(project_root: &Path) -> Option<PathBuf> {
    // Apple's stub exists only on macOS. Elsewhere the first Python on the PATH wins, as before.
    let stub = cfg!(target_os = "macos").then(|| Path::new("/usr/bin/python3"));
    pick_python(
        &safe_path_entries(project_root),
        project_root,
        stub,
        &|| {
            selected_developer_directory(Path::new("/usr/bin/xcode-select"), Duration::from_secs(2))
        },
    )
}

/// Picks a Python from the search folders, in order. Apple's stub (`stub`) is the last choice
/// whenever it might not work: if the selected developer folder is known to hold no python3 it
/// is refused, if it is known to hold one the stub is used where it stands, and if that cannot
/// be found out (`None`) the stub is only remembered, the search goes on, and it is used if
/// nothing else exists, so an uncertain answer never refuses a run.
fn pick_python(
    directories: &[PathBuf],
    project_root: &Path,
    stub: Option<&Path>,
    selection: &dyn Fn() -> Option<PathBuf>,
) -> Option<PathBuf> {
    let stub = stub.map(|stub| std::fs::canonicalize(stub).unwrap_or_else(|_| stub.to_path_buf()));
    let mut fallback: Option<PathBuf> = None;
    for directory in directories {
        for name in ["python3", "python"] {
            let candidate = directory.join(name);
            if !candidate.is_file() {
                continue;
            }
            let Ok(canonical) = std::fs::canonicalize(candidate) else {
                continue;
            };
            if canonical.starts_with(project_root) {
                continue;
            }
            if stub.as_ref() != Some(&canonical) {
                return Some(canonical);
            }
            match selection() {
                Some(selected) if selected.join("usr/bin/python3").is_file() => {
                    return Some(canonical)
                }
                Some(_) => {}
                None => {
                    fallback.get_or_insert(canonical);
                }
            }
        }
    }
    fallback
}

fn resolve_python(
    project_root: &Path,
    environment_root: Option<&str>,
    expected_fingerprint: Option<&str>,
) -> Result<Option<PathBuf>, String> {
    let Some(environment_root) = environment_root else {
        return Ok(find_allowed_python(project_root));
    };
    let attestation = attest_python_environment_path(project_root, environment_root)?;
    if expected_fingerprint.is_some_and(|expected| expected != attestation.fingerprint) {
        return Err(
            "Trusted Python runtime drifted after approval; trust it again before execution".into(),
        );
    }
    Ok(Some(PathBuf::from(attestation.interpreter)))
}

pub fn attest_python_environment(
    project_root: &str,
    environment_root: &str,
) -> Result<PythonEnvironmentAttestation, String> {
    let project_root = std::fs::canonicalize(project_root)
        .map_err(|_| "Target project is missing or unreadable".to_string())?;
    attest_python_environment_path(&project_root, environment_root)
}

fn attest_python_environment_path(
    project_root: &Path,
    environment_root: &str,
) -> Result<PythonEnvironmentAttestation, String> {
    let configured = Path::new(environment_root);
    if !configured.is_absolute() {
        return Err("Trusted Python environment must use an absolute path".into());
    }
    let metadata = std::fs::symlink_metadata(configured)
        .map_err(|_| "Trusted Python environment is missing or unreadable".to_string())?;
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return Err(
            "Trusted Python environment root must be a real directory, not a symlink".into(),
        );
    }
    let root = std::fs::canonicalize(configured)
        .map_err(|_| "Trusted Python environment cannot be resolved".to_string())?;
    if root.starts_with(project_root) || project_root.starts_with(&root) {
        return Err("Trusted Python environment must be separate from the target project".into());
    }
    #[cfg(windows)]
    let candidates = [root.join("Scripts/python.exe")];
    #[cfg(not(windows))]
    let candidates = [root.join("bin/python3"), root.join("bin/python")];
    for candidate in candidates {
        if candidate.is_file() {
            let target = std::fs::canonicalize(&candidate)
                .map_err(|_| "Trusted Python interpreter cannot be resolved".to_string())?;
            if target.starts_with(project_root) {
                return Err("Trusted Python interpreter resolves into the target project".into());
            }
            let fingerprint = python_environment_fingerprint(&root, &candidate, &target)?;
            return Ok(PythonEnvironmentAttestation {
                root: root.to_string_lossy().into_owned(),
                interpreter: candidate.to_string_lossy().into_owned(),
                fingerprint,
            });
        }
    }
    Err("Trusted Python environment has no bin/python3 or bin/python interpreter".into())
}

fn python_environment_fingerprint(
    root: &Path,
    interpreter: &Path,
    target: &Path,
) -> Result<String, String> {
    let mut hasher = Sha256::new();
    hasher.update(b"speccompanion-python-runtime-v1\0");
    hasher.update(root.to_string_lossy().as_bytes());
    hasher.update(interpreter.to_string_lossy().as_bytes());
    hasher.update(target.to_string_lossy().as_bytes());
    let metadata = std::fs::metadata(target)
        .map_err(|_| "Python interpreter metadata is unavailable".to_string())?;
    if metadata.len() > 256 * 1024 * 1024 {
        return Err("Python interpreter exceeds the attestation limit".into());
    }
    hasher.update(metadata.len().to_le_bytes());
    if let Ok(modified) = metadata.modified().and_then(|time| {
        time.duration_since(std::time::UNIX_EPOCH)
            .map_err(std::io::Error::other)
    }) {
        hasher.update(modified.as_nanos().to_le_bytes());
    }
    hash_file_into(&mut hasher, target, 256 * 1024 * 1024)?;
    let config = root.join("pyvenv.cfg");
    if let Ok(bytes) = std::fs::read(&config) {
        if bytes.len() > 64 * 1024 {
            return Err("Python environment configuration exceeds the attestation limit".into());
        }
        hasher.update(&bytes);
    }
    let mut packages = Vec::new();
    if let Ok(lib_entries) = std::fs::read_dir(root.join("lib")) {
        for python_dir in lib_entries.flatten() {
            let site_packages = python_dir.path().join("site-packages");
            if let Ok(entries) = std::fs::read_dir(site_packages) {
                for entry in entries.flatten() {
                    let name = entry.file_name().to_string_lossy().into_owned();
                    if name.ends_with(".dist-info") {
                        packages.push((name, entry.path()));
                    }
                }
            }
        }
    }
    packages.sort_by(|left, right| left.0.cmp(&right.0));
    if packages.len() > 2048 {
        return Err("Python environment package inventory exceeds the attestation limit".into());
    }
    for (package, path) in packages {
        hasher.update(package.as_bytes());
        hasher.update(b"\0");
        for evidence_file in ["METADATA", "RECORD"] {
            let path = path.join(evidence_file);
            if path.is_file() {
                hasher.update(evidence_file.as_bytes());
                hash_file_into(&mut hasher, &path, 2 * 1024 * 1024)?;
            }
        }
    }
    Ok(format!("sha256:{}", lowercase_hex(hasher.finalize())))
}

fn hash_file_into(hasher: &mut Sha256, path: &Path, limit: u64) -> Result<(), String> {
    let metadata =
        std::fs::metadata(path).map_err(|_| "Attested file is unreadable".to_string())?;
    if metadata.len() > limit {
        return Err("Attested file exceeds the fingerprint limit".into());
    }
    let bytes = std::fs::read(path).map_err(|_| "Attested file is unreadable".to_string())?;
    hasher.update(&bytes);
    Ok(())
}

fn safe_path(project_root: &Path, prepend: Option<&Path>) -> std::ffi::OsString {
    let mut entries = Vec::new();
    if let Some(prepend) = prepend {
        entries.push(prepend.to_path_buf());
    }
    entries.extend(safe_path_entries(project_root));
    std::env::join_paths(entries).unwrap_or_default()
}

/// Folders that hold developer tools on a Mac. A program opened by double click gets only
/// the system's short PATH, so Homebrew's folders are added after whatever PATH it has. Only
/// on macOS: elsewhere the search is exactly the inherited PATH.
const MAC_TOOL_DIRECTORIES: [&str; 4] = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"];

fn safe_path_entries(project_root: &Path) -> Vec<PathBuf> {
    let standard: &[&str] = if cfg!(target_os = "macos") {
        &MAC_TOOL_DIRECTORIES
    } else {
        &[]
    };
    path_entries(std::env::var_os("PATH"), project_root, standard)
}

/// The inherited PATH entries, minus relative ones and any inside the checked project, then
/// the given standard folders. (The runner's own folder, put first by `safe_path`, is the one
/// deliberate exception and is unchanged.)
fn path_entries(
    path: Option<std::ffi::OsString>,
    project_root: &Path,
    standard: &[&str],
) -> Vec<PathBuf> {
    let mut entries: Vec<PathBuf> = Vec::new();
    let from_environment = path
        .map(|value| std::env::split_paths(&value).collect::<Vec<_>>())
        .unwrap_or_default();
    for entry in from_environment
        .into_iter()
        .chain(standard.iter().map(PathBuf::from))
    {
        if entry.is_absolute() && !entry.starts_with(project_root) && !entries.contains(&entry) {
            entries.push(entry);
        }
    }
    entries
}

/// Asks `xcode-select --print-path` which developer folder is selected. Any failure, a missing
/// program, a non-zero exit or taking longer than the limit, gives `None`, which means unknown.
fn selected_developer_directory(program: &Path, limit: Duration) -> Option<PathBuf> {
    let mut child = Command::new(program)
        .arg("--print-path")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let status = match child.wait_timeout(limit) {
        Ok(Some(status)) => status,
        _ => {
            let _ = child.kill();
            let _ = child.wait();
            return None;
        }
    };
    if !status.success() {
        return None;
    }
    let mut text = String::new();
    child.stdout.take()?.read_to_string(&mut text).ok()?;
    let path = PathBuf::from(text.trim());
    (path.is_absolute()).then(|| normalize_developer_directory(path))
}

/// Apple accepts an Xcode app bundle as well as its Developer folder.
fn normalize_developer_directory(path: PathBuf) -> PathBuf {
    if path.extension().is_some_and(|extension| extension == "app") {
        path.join("Contents/Developer")
    } else {
        path
    }
}

const PYTHON_MISSING: &str = "Python 3 was not found. Install it from python.org or with Homebrew, or run xcode-select --install in Terminal for Apple's command line tools, then run the check again.";

fn runtime_unavailable(message: &str) -> ExecutionResult {
    ExecutionResult {
        status: "runtime_unavailable".into(),
        execution_time_ms: 0,
        stdout: String::new(),
        stderr: message.into(),
        execution_controls: ExecutionControls::default(),
    }
}

fn blocked(message: &str) -> ExecutionResult {
    ExecutionResult {
        status: "blocked".into(),
        execution_time_ms: 0,
        stdout: String::new(),
        stderr: message.into(),
        execution_controls: ExecutionControls::default(),
    }
}

#[cfg(unix)]
fn configure_process_group(command: &mut Command) {
    use std::os::unix::process::CommandExt;
    command.process_group(0);
}

#[cfg(not(unix))]
fn configure_process_group(_command: &mut Command) {}

#[cfg(unix)]
fn terminate_process_tree(child: &mut Child) {
    // The child is placed in its own process group before spawn. A negative PID
    // targets the whole group, including descendants created by a test runner.
    unsafe {
        libc::kill(-(child.id() as i32), libc::SIGKILL);
    }
}

#[cfg(not(unix))]
fn terminate_process_tree(child: &mut Child) {
    let _ = child.kill();
}

#[allow(dead_code)]
pub fn check_framework_available(framework: &str, working_dir: &str) -> bool {
    let Ok(root) = std::fs::canonicalize(working_dir) else {
        return false;
    };
    match framework {
        "jest" => root.join("node_modules/.bin/jest").is_file(),
        "vitest" => root.join("node_modules/.bin/vitest").is_file(),
        "pytest" => find_allowed_python(&root).is_some(),
        "unittest" => find_allowed_python(&root).is_some(),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    struct Fixture {
        root: PathBuf,
    }
    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!("spec-runner-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(&root).expect("fixture");
            Self { root }
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    #[test]
    fn rejects_path_traversal_and_option_injection_outside_project() {
        let fixture = Fixture::new();
        let outside =
            std::env::temp_dir().join(format!("--config=evil-{}.py", uuid::Uuid::new_v4()));
        fs::write(&outside, "assert True").expect("outside file");
        let error =
            validate_execution_paths(&outside.to_string_lossy(), &fixture.root.to_string_lossy())
                .expect_err("outside path must fail");
        assert!(error.to_string().contains("outside the target project"));
        let _ = fs::remove_file(outside);
    }

    #[test]
    fn missing_local_jest_is_explicitly_unknown() {
        let fixture = Fixture::new();
        let test = fixture.root.join("safe.test.js");
        fs::write(&test, "expect(1).toBe(1)").expect("test");
        let result = run_jest_test(&test.to_string_lossy(), &fixture.root.to_string_lossy())
            .expect("result");
        assert_eq!(result.status, "runtime_unavailable");
    }

    #[test]
    fn missing_local_vitest_is_explicitly_unknown() {
        let fixture = Fixture::new();
        let test = fixture.root.join("safe.test.ts");
        fs::write(&test, "expect(add(2, 3)).toBe(5)").expect("test");
        let result = run_vitest_test(&test.to_string_lossy(), &fixture.root.to_string_lossy())
            .expect("result");
        assert_eq!(result.status, "runtime_unavailable");
    }

    #[test]
    fn output_reader_caps_bytes_without_blocking_the_stream() {
        let input = vec![b'x'; 4096];
        let (output, truncated) = read_limited(input.as_slice(), 128);
        assert_eq!(output.len(), 128);
        assert!(truncated);
    }

    #[test]
    fn missing_pytest_module_is_runtime_unavailable_not_failed() {
        assert_eq!(
            normalize_runtime_failure("failed".into(), "/usr/bin/python3: No module named pytest"),
            "runtime_unavailable"
        );
    }

    #[test]
    fn trusted_python_environment_must_be_absolute_and_external() {
        let fixture = Fixture::new();
        let project_root = fs::canonicalize(&fixture.root).expect("canonical project");
        let relative =
            resolve_python(&project_root, Some(".venv"), None).expect_err("relative path");
        assert!(relative.contains("absolute path"));

        let inside = fixture.root.join(".venv");
        fs::create_dir_all(inside.join("bin")).expect("environment tree");
        let rejected = resolve_python(&project_root, Some(inside.to_string_lossy().as_ref()), None)
            .expect_err("project-controlled environment");
        assert!(rejected.contains("separate from the target project"));
    }

    #[cfg(unix)]
    #[test]
    fn trusted_python_environment_root_cannot_be_a_symlink() {
        use std::os::unix::fs::symlink;
        let fixture = Fixture::new();
        let environment =
            std::env::temp_dir().join(format!("spec-python-environment-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&environment).expect("environment");
        let link = fixture.root.with_extension("environment-link");
        symlink(&environment, &link).expect("environment link");
        let rejected = resolve_python(&fixture.root, Some(link.to_string_lossy().as_ref()), None)
            .expect_err("symlink root");
        assert!(rejected.contains("not a symlink"));
        let _ = fs::remove_file(link);
        let _ = fs::remove_dir_all(environment);
    }

    #[cfg(unix)]
    #[test]
    fn trusted_external_environment_executes_without_package_installation() {
        use std::os::unix::fs::symlink;
        let fixture = Fixture::new();
        let environment =
            std::env::temp_dir().join(format!("spec-python-environment-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(environment.join("bin")).expect("environment bin");
        let system_python = find_allowed_python(&fixture.root).expect("system Python");
        symlink(system_python, environment.join("bin/python3")).expect("python entry");
        let test = fixture.root.join("trusted_runtime_test.py");
        fs::write(
            &test,
            "import unittest\n\nclass TrustedRuntimeTest(unittest.TestCase):\n    def test_runtime(self):\n        self.assertEqual(2 + 3, 5)\n",
        )
        .expect("test");
        let result = run_unittest_test_with_environment(
            test.to_string_lossy().as_ref(),
            fixture.root.to_string_lossy().as_ref(),
            Some(environment.to_string_lossy().as_ref()),
        )
        .expect("execution result");
        assert_eq!(result.status, "passed", "stderr: {}", result.stderr);
        let _ = fs::remove_dir_all(environment);
    }

    #[cfg(unix)]
    #[test]
    fn changed_package_inventory_expires_runtime_trust() {
        use std::os::unix::fs::symlink;
        let fixture = Fixture::new();
        let environment =
            std::env::temp_dir().join(format!("spec-python-attestation-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(environment.join("bin")).expect("environment bin");
        fs::create_dir_all(environment.join("lib/python3.12/site-packages")).expect("packages");
        let system_python = find_allowed_python(&fixture.root).expect("system Python");
        symlink(system_python, environment.join("bin/python3")).expect("python entry");
        fs::write(
            environment.join("pyvenv.cfg"),
            "include-system-site-packages = false\n",
        )
        .expect("venv config");
        let dependency = environment.join("lib/python3.12/site-packages/dependency-1.0.dist-info");
        fs::create_dir_all(&dependency).expect("dependency marker");
        fs::write(
            dependency.join("RECORD"),
            "dependency.py,sha256=before,10\n",
        )
        .expect("package record");
        let project = fs::canonicalize(&fixture.root).expect("project");
        let trusted =
            attest_python_environment_path(&project, environment.to_string_lossy().as_ref())
                .expect("initial attestation");

        fs::write(dependency.join("RECORD"), "dependency.py,sha256=after,10\n")
            .expect("changed package record");
        let drift = resolve_python(
            &project,
            Some(environment.to_string_lossy().as_ref()),
            Some(&trusted.fingerprint),
        )
        .expect_err("changed inventory must expire trust");
        assert!(drift.contains("drifted after approval"));
        let _ = fs::remove_dir_all(environment);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn isolated_python_grants_writes_only_to_its_own_temp_directory() {
        let fixture = Fixture::new();
        let project = fs::canonicalize(&fixture.root).unwrap();
        let prepare = || {
            python_command(
                Path::new("/usr/bin/python3"),
                &[],
                &project,
                Some("macos_isolated"),
            )
            .expect("prepare isolated command")
        };
        let run = prepare();
        let env: std::collections::HashMap<_, _> = run.command.get_envs().collect();
        let temp = PathBuf::from(env[std::ffi::OsStr::new("TMPDIR")].expect("child TMPDIR"));
        for key in ["TEMP", "TMP"] {
            assert_eq!(env[std::ffi::OsStr::new(key)], Some(temp.as_os_str()));
        }
        assert_eq!(
            temp.parent().unwrap(),
            fs::canonicalize(std::env::temp_dir()).unwrap()
        );
        assert!(!temp.starts_with(&project));
        let args: Vec<_> = run.command.get_args().collect();
        assert_eq!(args[0], "-D");
        assert_eq!(
            args[1],
            std::ffi::OsStr::new(&format!("RUN_TMP={}", temp.display()))
        );
        assert_eq!(args[2], "-p");
        assert_eq!(
            args[3],
            r#"(version 1)(allow default)(deny network*)(deny file-write*)(allow file-write* (subpath (param "RUN_TMP")))(allow file-write-data (literal "/dev/null"))"#
        );
        assert_eq!(
            run.controls.filesystem_write,
            format!("denied_except:{},/dev/null", temp.display())
        );
        let other = prepare();
        assert_ne!(
            other.controls.filesystem_write,
            run.controls.filesystem_write
        );
        fs::write(temp.join("pytest-output"), b"captured").expect("write scratch file");
        drop(run);
        assert!(!temp.exists());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_isolated_profile_denies_network_and_project_writes() {
        let fixture = Fixture::new();
        let test = fixture.root.join("isolated_test.py");
        fs::write(
            &test,
            "import socket, unittest\nfrom pathlib import Path\n\nclass IsolationTest(unittest.TestCase):\n    def test_denials(self):\n        with self.assertRaises(PermissionError): socket.create_connection(('127.0.0.1', 9), timeout=0.1)\n        with self.assertRaises(PermissionError): Path('escape.txt').write_text('bad')\n",
        )
        .expect("test");
        let result = run_unittest_test_with_attested_environment(
            test.to_string_lossy().as_ref(),
            fixture.root.to_string_lossy().as_ref(),
            None,
            None,
            Some("macos_isolated"),
        )
        .expect("isolated execution");
        assert_eq!(result.status, "passed", "{}", result.stderr);
        assert_eq!(result.execution_controls.platform, "macos");
        assert_eq!(result.execution_controls.isolation_backend, "sandbox-exec");
        assert_eq!(result.execution_controls.network, "denied");
        assert_eq!(result.execution_controls.child_process, "not_enforced");
        assert!(!fixture.root.join("escape.txt").exists());
    }

    #[test]
    #[ignore = "set SPECCOMPANION_DOGFOOD_PROJECT, SPECCOMPANION_DOGFOOD_TEST, and SPECCOMPANION_DOGFOOD_PYTHON_ENV"]
    fn dogfoods_a_dependencyful_external_python_environment() {
        let project = std::env::var("SPECCOMPANION_DOGFOOD_PROJECT").expect("dogfood project");
        let test = std::env::var("SPECCOMPANION_DOGFOOD_TEST").expect("dogfood test");
        let environment =
            std::env::var("SPECCOMPANION_DOGFOOD_PYTHON_ENV").expect("dogfood environment");
        let result = run_pytest_test_with_environment(&test, &project, Some(&environment))
            .expect("dogfood execution");
        assert_eq!(result.status, "passed", "stderr: {}", result.stderr);
    }

    #[cfg(unix)]
    fn write_node_runner(root: &Path, name: &str, source: &str) {
        use std::os::unix::fs::PermissionsExt;
        let directory = root.join("node_modules/.bin");
        fs::create_dir_all(&directory).expect("runner directory");
        let runner = directory.join(name);
        fs::write(&runner, source).expect("runner source");
        let mut permissions = fs::metadata(&runner)
            .expect("runner metadata")
            .permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(runner, permissions).expect("runner permissions");
    }

    #[cfg(unix)]
    #[test]
    fn command_like_test_filename_is_passed_as_data() {
        let fixture = Fixture::new();
        let marker = fixture.root.join("should-not-exist");
        let test = fixture.root.join("safe;touch should-not-exist.test.js");
        fs::write(&test, "expect(add(2, 3)).toBe(5)").expect("test");
        write_node_runner(
            &fixture.root,
            "jest",
            "#!/usr/bin/env node\nprocess.exit(0);\n",
        );
        let result = run_jest_test(&test.to_string_lossy(), &fixture.root.to_string_lossy())
            .expect("execution result");
        assert_eq!(result.status, "passed");
        assert!(
            !marker.exists(),
            "filename must never be shell-interpolated"
        );
    }

    #[cfg(unix)]
    #[test]
    fn vitest_runner_receives_the_contained_path_without_shell_interpolation() {
        let fixture = Fixture::new();
        let marker = fixture.root.join("vitest-should-not-exist");
        let test = fixture
            .root
            .join("safe;touch vitest-should-not-exist.test.ts");
        fs::write(&test, "expect(add(2, 3)).toBe(5)").expect("test");
        write_node_runner(
            &fixture.root,
            "vitest",
            "#!/usr/bin/env node\nprocess.exit(0);\n",
        );
        let result = run_vitest_test(&test.to_string_lossy(), &fixture.root.to_string_lossy())
            .expect("execution result");
        assert_eq!(result.status, "passed");
        assert!(!marker.exists());
    }

    #[test]
    fn unittest_executes_a_contained_stdlib_test_without_bytecode_writes() {
        let fixture = Fixture::new();
        fs::create_dir_all(fixture.root.join("src/example")).expect("source tree");
        fs::create_dir_all(fixture.root.join("tests")).expect("test tree");
        fs::write(fixture.root.join("src/example/__init__.py"), "").expect("package");
        fs::write(
            fixture.root.join("src/example/math.py"),
            "def add(left, right):\n    return left + right\n",
        )
        .expect("source");
        let test = fixture.root.join("tests/test_math.py");
        fs::write(
            &test,
            "import unittest\nfrom example.math import add\n\nclass MathTests(unittest.TestCase):\n    def test_add(self):\n        self.assertEqual(add(2, 3), 5)\n",
        )
        .expect("test");
        let result = run_unittest_test(&test.to_string_lossy(), &fixture.root.to_string_lossy())
            .expect("execution result");
        assert_eq!(result.status, "passed", "stderr: {}", result.stderr);
        assert!(!fixture.root.join("tests/__pycache__").exists());
        assert!(!fixture.root.join("src/example/__pycache__").exists());
    }

    #[cfg(unix)]
    #[test]
    fn timeout_kills_the_runner_process_tree() {
        let fixture = Fixture::new();
        let marker = fixture.root.join("descendant-survived");
        let test = fixture.root.join("timeout.test.js");
        fs::write(&test, "expect(run()).toBe('bounded')").expect("test");
        let marker_json =
            serde_json::to_string(marker.to_string_lossy().as_ref()).expect("marker json");
        let child_script =
            format!("setTimeout(() => require('fs').writeFileSync({marker_json}, 'bad'), 500)");
        let child_json = serde_json::to_string(&child_script).expect("child json");
        let runner = format!(
            "#!/usr/bin/env node\nrequire('child_process').spawn(process.execPath, ['-e', {child_json}], {{stdio:'ignore'}});\nsetTimeout(() => {{}}, 5000);\n"
        );
        write_node_runner(&fixture.root, "jest", &runner);
        let result = run_jest_test_with_config(
            &test.to_string_lossy(),
            &fixture.root.to_string_lossy(),
            RunnerConfig {
                timeout: Duration::from_millis(100),
                output_limit: 1024,
            },
        )
        .expect("execution result");
        assert_eq!(result.status, "timed_out");
        std::thread::sleep(Duration::from_millis(700));
        assert!(
            !marker.exists(),
            "descendant should be terminated with the process group"
        );
    }

    // These assertions use Unix absolute paths.
    #[cfg(unix)]
    #[test]
    fn tool_search_includes_homebrew_when_the_app_has_no_path() {
        let entries = path_entries(None, Path::new("/work/project"), &MAC_TOOL_DIRECTORIES);
        assert!(entries.contains(&PathBuf::from("/opt/homebrew/bin")));
        assert!(entries.contains(&PathBuf::from("/usr/local/bin")));
        assert!(entries.iter().all(|entry| entry.is_absolute()));
    }

    #[cfg(unix)]
    #[test]
    fn tool_search_adds_nothing_outside_macos() {
        let given = std::env::join_paths(["/custom/bin", "/usr/bin"]).unwrap();
        let entries = path_entries(Some(given), Path::new("/work/project"), &[]);
        assert_eq!(
            entries,
            vec![PathBuf::from("/custom/bin"), PathBuf::from("/usr/bin")]
        );
    }

    #[cfg(unix)]
    #[test]
    fn tool_search_keeps_the_given_path_first_without_repeats() {
        let given =
            std::env::join_paths(["/custom/bin", "/usr/local/bin", "relative/bin"]).unwrap();
        let entries = path_entries(
            Some(given),
            Path::new("/work/project"),
            &MAC_TOOL_DIRECTORIES,
        );
        assert_eq!(entries[0], PathBuf::from("/custom/bin"));
        assert_eq!(entries[1], PathBuf::from("/usr/local/bin"));
        assert_eq!(
            entries
                .iter()
                .filter(|entry| **entry == PathBuf::from("/usr/local/bin"))
                .count(),
            1
        );
        assert!(!entries.iter().any(|entry| entry.ends_with("relative/bin")));
    }

    #[cfg(unix)]
    #[test]
    fn tool_search_still_refuses_inherited_folders_inside_the_checked_project() {
        let given =
            std::env::join_paths(["/work/project/tools", "/work/project/node_modules/.bin"])
                .unwrap();
        let entries = path_entries(
            Some(given),
            Path::new("/work/project"),
            &MAC_TOOL_DIRECTORIES,
        );
        assert!(entries
            .iter()
            .all(|entry| !entry.starts_with("/work/project")));
        // A project that holds the standard folders themselves loses them too.
        let inside = path_entries(None, Path::new("/opt/homebrew"), &MAC_TOOL_DIRECTORIES);
        assert!(!inside.contains(&PathBuf::from("/opt/homebrew/bin")));
    }

    #[cfg(unix)]
    fn stand_in(directory: &Path, name: &str, body: &str) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let path = directory.join(name);
        fs::write(&path, format!("#!/bin/sh\n{body}\n")).expect("script");
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).expect("mode");
        path
    }

    #[cfg(unix)]
    #[test]
    fn selected_developer_directory_reads_the_stand_in_and_treats_failure_as_unknown() {
        let fixture = Fixture::new();
        let limit = Duration::from_secs(2);
        let ok = stand_in(
            &fixture.root,
            "xcode-select-ok",
            "echo /Applications/Xcode.app",
        );
        assert_eq!(
            selected_developer_directory(&ok, limit),
            Some(PathBuf::from("/Applications/Xcode.app/Contents/Developer"))
        );
        let failing = stand_in(&fixture.root, "xcode-select-fails", "echo boom >&2; exit 2");
        assert_eq!(selected_developer_directory(&failing, limit), None);
        let empty = stand_in(&fixture.root, "xcode-select-empty", "exit 0");
        assert_eq!(selected_developer_directory(&empty, limit), None);
        let slow = stand_in(&fixture.root, "xcode-select-slow", "sleep 5; echo /x");
        let started = Instant::now();
        assert_eq!(
            selected_developer_directory(&slow, Duration::from_millis(200)),
            None
        );
        assert!(started.elapsed() < Duration::from_secs(3));
        assert_eq!(
            selected_developer_directory(&fixture.root.join("missing"), limit),
            None
        );
    }

    #[test]
    fn developer_directory_accepts_an_xcode_app_bundle() {
        assert_eq!(
            normalize_developer_directory(PathBuf::from("/Applications/Xcode.app")),
            PathBuf::from("/Applications/Xcode.app/Contents/Developer")
        );
        assert_eq!(
            normalize_developer_directory(PathBuf::from(
                "/Applications/Xcode.app/Contents/Developer"
            )),
            PathBuf::from("/Applications/Xcode.app/Contents/Developer")
        );
    }

    // Finder's short PATH puts Apple's /usr/bin first; installed Pythons are in the folders
    // the app adds after it.
    #[cfg(unix)]
    struct PythonFolders {
        usr_bin: PathBuf,
        local_bin: PathBuf,
        project: PathBuf,
    }

    #[cfg(unix)]
    fn python_folders(fixture: &Fixture, stub: bool, installed: bool) -> PythonFolders {
        let base = fs::canonicalize(&fixture.root).expect("base");
        let usr_bin = base.join("usr-bin");
        let local_bin = base.join("usr-local-bin");
        let project = base.join("project");
        fs::create_dir_all(&project).expect("project");
        fs::create_dir_all(&usr_bin).expect("usr bin");
        fs::create_dir_all(&local_bin).expect("local bin");
        if stub {
            stand_in(&usr_bin, "python3", "exit 1");
        }
        if installed {
            stand_in(&local_bin, "python3", "exit 0");
        }
        PythonFolders {
            usr_bin,
            local_bin,
            project,
        }
    }

    #[cfg(unix)]
    #[test]
    fn an_installed_python_beats_the_stub_when_the_developer_selection_cannot_be_read() {
        let fixture = Fixture::new();
        let folders = python_folders(&fixture, true, true);
        let stub = folders.usr_bin.join("python3");
        // A failing xcode-select stand-in: the answer is unknown.
        let failing = stand_in(&fixture.root, "xcode-select-fails", "exit 2");
        let unknown = || selected_developer_directory(&failing, Duration::from_secs(2));
        assert_eq!(unknown(), None);
        let chosen = pick_python(
            &[folders.usr_bin.clone(), folders.local_bin.clone()],
            &folders.project,
            Some(&stub),
            &unknown,
        );
        assert_eq!(chosen, Some(folders.local_bin.join("python3")));
    }

    #[cfg(unix)]
    #[test]
    fn the_stub_is_still_tried_when_nothing_else_exists_and_the_answer_is_unknown() {
        let fixture = Fixture::new();
        let folders = python_folders(&fixture, true, false);
        let stub = folders.usr_bin.join("python3");
        let chosen = pick_python(
            &[folders.usr_bin.clone(), folders.local_bin.clone()],
            &folders.project,
            Some(&stub),
            &|| None,
        );
        assert_eq!(chosen, Some(stub));
    }

    #[cfg(unix)]
    #[test]
    fn a_stub_known_to_lack_tools_is_refused_and_a_known_good_one_keeps_its_place() {
        let fixture = Fixture::new();
        let folders = python_folders(&fixture, true, true);
        let stub = folders.usr_bin.join("python3");
        let dirs = [folders.usr_bin.clone(), folders.local_bin.clone()];
        let empty = fixture.root.join("empty-developer-dir");
        fs::create_dir_all(&empty).expect("empty");
        assert_eq!(
            pick_python(&dirs, &folders.project, Some(&stub), &|| Some(
                empty.clone()
            )),
            Some(folders.local_bin.join("python3"))
        );
        // Kept alive until the assertion, and the stub is checked to exist when it is judged.
        let only_fixture = Fixture::new();
        let only_stub = python_folders(&only_fixture, true, false);
        let only_stub_path = only_stub.usr_bin.join("python3");
        assert!(
            only_stub_path.is_file(),
            "the stub exists when it is judged"
        );
        assert_eq!(
            pick_python(
                &[only_stub.usr_bin.clone()],
                &only_stub.project,
                Some(&only_stub_path),
                &|| Some(empty.clone())
            ),
            None
        );
        let xcode = fixture.root.join("Xcode.app/Contents/Developer");
        fs::create_dir_all(xcode.join("usr/bin")).expect("xcode");
        fs::write(xcode.join("usr/bin/python3"), "").expect("python");
        assert_eq!(
            pick_python(&dirs, &folders.project, Some(&stub), &|| Some(
                xcode.clone()
            )),
            Some(stub)
        );
    }

    #[cfg(unix)]
    #[test]
    fn without_a_stub_the_first_python_on_the_path_wins() {
        let fixture = Fixture::new();
        let folders = python_folders(&fixture, true, true);
        // /usr/bin/python3 is an ordinary interpreter here and must not be second-guessed.
        let chosen = pick_python(
            &[folders.usr_bin.clone(), folders.local_bin.clone()],
            &folders.project,
            None,
            &|| panic!("the developer selection must not be consulted"),
        );
        assert_eq!(chosen, Some(folders.usr_bin.join("python3")));
    }
}
