@echo off
setlocal
pushd "%~dp0.."
if errorlevel 1 goto fail
node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 24 ? 0 : 1)"
if errorlevel 1 (
  echo Node.js 24 is required.
  goto fail
)
if not exist "web\node_modules\vite\bin\vite.js" (
  echo Preparing the web application with pnpm...
  call pnpm --dir web install --frozen-lockfile --ignore-scripts
  if errorlevel 1 goto fail
)
node --disable-warning=ExperimentalWarning deploy/erp-check.ts
if errorlevel 1 goto fail
popd
exit /b 0
:fail
echo Check Node.js 24, pnpm 11 and the project files.
pause
exit /b 1
