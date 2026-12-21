function applyVsCodeStyles() {
	const style = document.createElement('style');
	style.textContent = `
		body {
			color: var(--vscode-foreground) !important;
			background-color: var(--vscode-background) !important;
		}

		.model-name {
			color: var(--vscode-foreground) !important;
		}

		select > option {
			background: var(--vscode-input-foreground) !important;
			color: var(--vscode-input-background) !important;
		}

		.model-select {
			color: var(--vscode-foreground) !important;
		}

		#send-button {
			color: var(--vscode-foreground) !important;
		}

		#file-autocomplete-menu > div {
			color: var(--vscode-foreground) !important;
		}

		#file-autocomplete-menu > div > small {
			color: var(--vscode-foreground) !important;
		}

		#canvasdiv,
		#container-canvas,
		#prompt-engineering-div,
		#prompt-engineering-div .fullscreen-panel,
		#prompt-engineering-div .fullscreen-panel-content {
			background: var(--vscode-sideBar-background, var(--vscode-editor-background, #ffffff)) !important;
			background-color: var(--vscode-sideBar-background, var(--vscode-editor-background, #ffffff)) !important;
			color: var(--vscode-foreground) !important;
		}

		#prompt-engineering-div .prompt-engineering-composer,
		#prompt-engineering-div .prompt-engineering-composer:focus-within {
			background: var(--vscode-input-background, var(--vscode-editor-background, #ffffff)) !important;
			background-color: var(--vscode-input-background, var(--vscode-editor-background, #ffffff)) !important;
			color: var(--vscode-foreground) !important;
		}


		#prompt-engineering-div .prompt-engineering-command-option,
		#prompt-engineering-div .prompt-engineering-command-name,
		#prompt-engineering-div .prompt-engineering-command-text,
		#prompt-engineering-div .prompt-engineering-command-icon {
			color: var(--vscode-foreground) !important;
		}

		#prompt-engineering-div .prompt-engineering-record-button,
		#prompt-engineering-div .prompt-engineering-record-button span {
			color: var(--vscode-foreground) !important;
		}

		#canvasdiv .image-placeholder {
			background-image:
				linear-gradient(45deg, color-mix(in srgb, var(--vscode-foreground) 10%, transparent) 25%, transparent 25%),
				linear-gradient(-45deg, color-mix(in srgb, var(--vscode-foreground) 10%, transparent) 25%, transparent 25%),
				linear-gradient(45deg, transparent 75%, color-mix(in srgb, var(--vscode-foreground) 10%, transparent) 75%),
				linear-gradient(-45deg, transparent 75%, color-mix(in srgb, var(--vscode-foreground) 10%, transparent) 75%) !important;
			background-color: transparent !important;
		}
	`;
	document.head.appendChild(style);
}

window.addEventListener('load', () => {
	if (window.acquireVsCodeApi) {
		applyVsCodeStyles();
	}
});
