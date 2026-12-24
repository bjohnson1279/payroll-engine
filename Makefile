# Called by "sam build" (template.yaml), in a copy of this directory, to make the Lambda package.
build-PayrollEngineFunction:
	npm ci --ignore-scripts
	npm run build
	npm prune --omit=dev --ignore-scripts
	cp -R dist node_modules package.json "$(ARTIFACTS_DIR)"
