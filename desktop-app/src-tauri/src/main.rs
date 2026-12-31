// Prevents additional console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bench;
mod bootstrap;
mod browser;
mod cli;
mod deps;
mod fs;
mod git;
mod ide;
mod launch;
mod menu;
mod macos_permissions;
mod open_terminal;
mod platform;
mod power;
mod resources;
mod rpc;
mod screen;
mod settings;
mod share;
mod state;
mod tray;
mod voice;

use tauri::Manager;

use rpc::commands as rpc_commands;
use state::AppState;

fn main() {
	// Linux: WebKitGTK's DMABUF renderer can produce black/blank windows (or a
	// black webview the moment GPU-accelerated CSS lands, e.g. backdrop-filter
	// on a newly rendered message) on bleeding-edge GPU stacks — fresh distros
	// like Ubuntu 26.04 with new Mesa or NVIDIA drivers. Tauri's standard
	// workaround is disabling the DMABUF renderer; local compositing still uses
	// accelerated paths, and the visual difference is imperceptible for a chat
	// UI. Respect an explicit user override either way (they may set "0" or
	// have their own environment reasons).
	#[cfg(target_os = "linux")]
	if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
		std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
	}

	// On macOS, make sure the app is a foreground (regular) application before
	// any windows are created. Without this, launching from certain contexts
	// (terminal, installer, quarantined DMG) can leave the process running but
	// its windows hidden from the user because NSApplication is not activated.
	#[cfg(target_os = "macos")]
	#[allow(unexpected_cfgs)]
	unsafe {
		use objc::{msg_send, sel, sel_impl};
		let cls = objc::runtime::Class::get("NSApplication").expect("NSApplication");
		let app: *mut objc::runtime::Object = msg_send![cls, sharedApplication];
		let _: () = msg_send![app, activateIgnoringOtherApps: true];
	}

	// A second launch (Explorer "Open with", terminal) forwards its path
	// arguments to the running instance instead of starting a rival window.
	#[cfg(windows)]
	launch::register_explorer_verbs();

	let app = tauri::Builder::default()
		.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
			for argument in argv.iter().skip(1) {
				launch::deliver(app, argument);
			}
			// A bare second launch (double-click on the icon) still has to
			// surface the running window.
			launch::focus_main(app);
		}))
		.plugin(tauri_plugin_shell::init())
		.plugin(tauri_plugin_dialog::init())
		.plugin(tauri_plugin_updater::Builder::new().build())
		.plugin(tauri_plugin_process::init())
		.manage(AppState::default())
		.manage(bench::BenchState::default())
		.manage(browser::tabs::TabsState::default())
		.manage(browser::downloads::DownloadsState::default())
		.manage(browser::agentserver::AgentGateState::default())
		.manage(ide::IdeState::default())
		.manage(screen::ScreenShareState::default())
		.manage(power::KeepAwakeState::default())
		.plugin(tauri_plugin_opener::init())
		.invoke_handler(tauri::generate_handler![
			browser::tabs::browser_supported,
			browser::tabs::browser_layered,
			browser::tabs::browser_set_page_input,
			browser::tabs::browser_tab_list,
			browser::tabs::browser_open_tab,
			browser::tabs::browser_view_show,
			browser::tabs::browser_navigate_tab,
			browser::tabs::browser_tab_action,
			browser::tabs::browser_set_tab_zoom,
			browser::tabs::browser_close_tab,
			browser::tabs::browser_find_in_page,
			browser::agent::browser_agent,
			browser::capture::browser_capture_supported,
			browser::capture::browser_capture,
			browser::mute::browser_tab_mute,
			browser::permissions::browser_reset_mic_permission,
			browser::downloads::browser_download_decide,
			browser::downloads::browser_download_folder,
			browser::downloads::browser_download_folder_pick,
			browser::downloads::browser_download_open,
			browser::downloads::browser_download_reveal,
			// gateway only exists on macOS; generate_handler! supports
			// attributes on entries so the list stays cfg-matched.
			#[cfg(target_os = "macos")]
			browser::gateway::browser_gateway_url,
			browser::agentserver::browser_agent_server_url,
			browser::agentserver::browser_set_agent_server_enabled,
			browser::agentserver::browser_agent_decide,
			browser::agentserver::browser_get_permission_mode,
			browser::agentserver::browser_set_permission_mode,
			cli::get_initial_workspace,
			bootstrap::bootstrap_cli,
			deps::ensure_dependencies,
			deps::dependencies_status,
			deps::install_xcode_command_line_tools,
			deps::dependencies_notices,
			deps::dependency_license,
			bench::bench_list_tasks,
			bench::bench_scaffold,
			bench::bench_start,
			bench::bench_stop,
			voice::voice_transcribe,
			voice::voice_synthesize,
			voice::voice_fetch_json,
			screen::screen_share_sources,
			screen::screen_share_status,
			screen::screen_share_start,
			screen::screen_share_stop,
			screen::screen_share_capture,
			screen::screen_share_latest,
			screen::screen_share_request_permission,
			power::keep_awake_set,
			power::keep_awake_status,
			rpc_commands::connect,
			rpc_commands::disconnect,
			rpc_commands::send_command,
			rpc_commands::cancel_command,
			rpc_commands::rpc_ready,
			rpc_commands::send_ui_response,
			git::git_status,
			git::git_diff,
			git::git_branch_diff,
			git::git_file_content,
			git::git_stage,
			git::git_unstage,
			git::git_discard,
			git::git_staged_diff,
			git::git_commit,
			fs::debug_log,
			fs::canonicalize_path,
			fs::read_text_file,
			fs::file_info,
			fs::read_file_base64,
			fs::write_file_base64,
			fs::list_files,
			fs::list_directory,
			ide::write_text_file,
			ide::ide_list_dir,
			ide::ide_index_files,
			ide::ide_reveal_path,
			ide::ide_create_dir,
			ide::ide_create_file,
			ide::ide_delete_path,
			ide::ide_rename_path,
			ide::ide_search_workspace,
			ide::ide_pty_spawn,
			ide::ide_pty_write,
			ide::ide_pty_resize,
			ide::ide_pty_kill,
			open_terminal::open_terminal_docker_status,
			open_terminal::open_terminal_docker_setup,
			open_terminal::open_terminal_docker_action,
			open_terminal::open_terminal_docker_logs,
			open_terminal::open_terminal_install_docker,
			platform::platform_info,
			platform::platform_request,
			platform::platform_request_bytes,
			settings::get_settings_paths,
			settings::read_settings_file,
			settings::write_settings_file,
			settings::read_auth_file,
			settings::read_subagents_file,
			settings::read_teams,
			settings::get_project_trust,
			settings::set_project_trust,
			settings::write_auth_file,
			settings::read_models_file,
			settings::write_models_file,
			settings::fetch_provider_models,
			settings::read_keybindings_file,
			settings::write_keybindings_file,
			settings::get_memory,
			settings::set_memory,
			settings::reveal_in_file_manager,
			settings::open_file_in_editor,
			resources::resolve_resources,
			resources::list_packages,
			resources::install_package,
			resources::remove_package,
			resources::update_package,
			resources::toggle_resource,
			resources::list_skill_details,
			share::share_session_gist,
			tray::tray_status,
		])
		.setup(|app| {
			let app_handle = app.handle().clone();
			app.manage(tray::TrayState::default());

			// File diagnostics (level Info): `open`-launched builds have no
			// stderr, and the browser panel's proxy/routing decisions are the
			// first thing a blank tab wants to show. One file per run.
			if let Ok(dir) = app.path().app_local_data_dir() {
				// The dir may not exist on first ever launch: missing browser
				// diagnostics must never take the app down with it.
				if std::fs::create_dir_all(&dir).is_ok() {
					if let Ok(file) = std::fs::OpenOptions::new()
						.create(true)
						.write(true)
						.truncate(true)
						.open(dir.join("browser-debug.log"))
					{
						if let Err(error) =
							log::set_boxed_logger(Box::new(FileLogger(std::sync::Mutex::new(file))))
						{
							// Terminal-visible too: Finder-launched builds have no stderr,
							// terminal-launched ones do, and this failure is diagnostic gold.
							eprintln!("logger init failed: {error}");
						}
						// log's runtime max level defaults to Off; nothing is written
						// until it is raised. Must also happen after set_boxed_logger
						// in case anything in between resets it.
						log::set_max_level(log::LevelFilter::Info);
						log::error!("logger canary: browser diagnostics live");
						log::info!("desktop started, browser diagnostics to browser-debug.log");
					}
				}
			}

			// The agent browser MCP server starts with the app; the settings
			// toggle only gates dispatch later on.
			browser::agentserver::ensure_started(&app_handle);

			// The platform server (sessions, voice, extensions, collab) starts
			// with the app when none is already running, and is stopped on exit.
			platform::ensure_started();

			// Build and set the app menu.
			// Register the menu event handler on every platform (cheap, no UI).
			app_handle.on_menu_event(move |app, event| {
				menu::handle_menu_event(app, event);
			});

			// Build and set the app menu + tray. On Linux this is deferred to
			// RunEvent::Ready (see the run handler below): GTK-backed menus
			// (muda menubar, libappindicator tray menu) can render empty when
			// their widgets are created before the glib main loop is servicing
			// events. macOS and Windows are unaffected and keep setup-time
			// creation so the app menu exists before the first window shows.
			#[cfg(not(target_os = "linux"))]
			{
				let menu = menu::build_menu(&app_handle)?;
				app_handle.set_menu(menu).map_err(|e| e.to_string())?;

				// Build the system tray.
				let _tray = tray::build_tray(&app_handle)?;
			}
			#[cfg(target_os = "linux")]
			{
				let _ = &app_handle;
			};

			// Explicitly show and focus the main window on startup. Frameless
			// windows (decorations=false on Windows/Linux; macOS uses the
			// overlay titlebar) can otherwise appear hidden or not respond to
			// Dock clicks / taskbar / cmd-tab activation.
			if let Some(window) = app_handle.get_webview_window("main") {
				let _ = window.unminimize();
				let _ = window.show();
				let _ = window.set_focus();

				// Linux: recover from WebKitGTK WebProcess crashes. A content-triggered
				// crash (huge tool output, GPU-path failure on exotic drivers) otherwise
				// leaves the window permanently black until a manual restart. The
				// signal fires on the main thread; log the reason, tell the frontend,
				// and reload the webview in place.
				#[cfg(target_os = "linux")]
				{
					use glib::object::ObjectExt as _;
					use tauri::Emitter;
					let handle = app_handle.clone();
					window.with_webview(move |platform| {
						let wk = platform.inner();
						let _ = wk.connect("web-process-terminated", false, move |values| {
							eprintln!(
								"linux: webview web process terminated (reason {:?}); reloading",
								values.get(1).and_then(|v| v.get::<i32>().ok()),
							);
							let _ = handle.emit("desktop://webprocess-crashed", ());
							if let Some(Ok(view)) =
								values.first().map(|v| v.get::<webkit2gtk::WebView>())
							{
								// The pinned webkit2gtk 2.0.2 bindings name the reload binding
								// `n` (gir mangling quirk); call the C symbol directly instead.
								use glib::translate::ToGlibPtr as _;
								unsafe {
									webkit2gtk::ffi::webkit_web_view_reload(view.to_glib_none().0);
								}
							}
							None
						});
					});
				}
			}

			Ok(())
		})
		// Handle window close events for minimize-to-tray behavior. When enabled,
		// hiding the window keeps the app running in the tray instead of quitting.
		.on_window_event(|window, event| {
			use tauri::WindowEvent;
			if let WindowEvent::CloseRequested { api, .. } = event {
				if tray::minimize_to_tray_enabled() {
					let _ = window.hide();
					api.prevent_close();
				}
				// Otherwise, let the close proceed normally (app exits).
			}
		})
		.build(tauri::generate_context!())
		.expect("error while building tauri application");

	app.run(|app_handle, event| {
		// Stop a platform server this app started before the process tree goes.
		if let tauri::RunEvent::Exit = event {
			tauri::async_runtime::block_on(platform::shutdown());
		}
		// On Linux, build the menu bar + tray only after the event loop is
		// running. See the setup() comment for why.
		#[cfg(target_os = "linux")]
		if let tauri::RunEvent::Ready = event {
			match menu::build_menu(app_handle) {
				Ok(menu) => {
					if let Err(e) = app_handle.set_menu(menu) {
						eprintln!("linux: failed to set app menu: {e}");
					}
				}
				Err(e) => eprintln!("linux: failed to build app menu: {e}"),
			}
			if let Err(e) = tray::build_tray(app_handle) {
				eprintln!("linux: failed to build tray: {e}");
			}
		}

		// Finder's "Open With A-Coder Desktop" (and any file-open handoff)
		// arrives as URLs after the app is running.
		#[cfg(target_os = "macos")]
		if let tauri::RunEvent::Opened { urls } = &event {
			for url in urls {
				if let Ok(path) = url.to_file_path() {
					if launch::deliver(app_handle, path.to_string_lossy().as_ref()) {
						launch::focus_main(app_handle);
					}
				}
			}
		}

		// On macOS, clicking the Dock icon when the app is running emits Reopen.
		// Make sure the main window is shown and focused in that case.
		#[cfg(target_os = "macos")]
		if let tauri::RunEvent::Reopen { .. } = event {
			if let Some(window) = app_handle.get_webview_window("main") {
				let _ = window.unminimize();
				let _ = window.show();
				let _ = window.set_focus();
			}
		}
	});
}

/// Minimal file logger: every line written and flushed immediately, so
/// diagnostics survive even the crash that made them interesting.
struct FileLogger(std::sync::Mutex<std::fs::File>);

impl log::Log for FileLogger {
	fn enabled(&self, metadata: &log::Metadata) -> bool {
		metadata.level() <= log::Level::Info
	}

	fn log(&self, record: &log::Record) {
		if self.enabled(record.metadata()) {
			use std::io::Write as _;
			if let Ok(mut file) = self.0.lock() {
				let _ = writeln!(
					file,
					"{} [{}] {}",
					std::time::SystemTime::now()
						.duration_since(std::time::UNIX_EPOCH)
						.map(|d| d.as_secs())
						.unwrap_or(0),
					record.level(),
					record.args()
				);
				let _ = file.flush();
			}
		}
	}

	fn flush(&self) {
		use std::io::Write as _;
		if let Ok(mut file) = self.0.lock() {
			let _ = file.flush();
		}
	}
}
