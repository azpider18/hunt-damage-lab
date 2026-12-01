# One-time publish: GitHub repo + Pages + data gist + Actions secret/variable + first data upload.
# Needs git and the GitHub CLI (gh). Run it from the project folder:
#   powershell -ExecutionPolicy Bypass -File .\tools\publish.ps1 -Repo hunt-damage-lab
# Safe to run again: every step skips what already exists.
param([string]$Repo = "hunt-damage-lab")
# native commands report failures through $LASTEXITCODE (checked where it matters);
# "Continue" keeps Windows PowerShell from aborting on their stderr output
$ErrorActionPreference = "Continue"

function Step($text) { Write-Host "`n== $text" -ForegroundColor Cyan }

Step "Tools"
if (-not (Get-Command gh -ErrorAction SilentlyContinue)) {
  Write-Host "GitHub CLI (gh) is not installed. Install it, open a NEW terminal and run this script again:" -ForegroundColor Yellow
  Write-Host "  winget install --id GitHub.cli -e"
  exit 1
}
if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  Write-Host "git is not installed:  winget install --id Git.Git -e   (then open a NEW terminal)" -ForegroundColor Yellow
  exit 1
}

Step "GitHub login (browser)"
gh auth status *> $null
if ($LASTEXITCODE -ne 0) { gh auth login --web -s "gist,repo,workflow" }
$owner = gh api user --jq .login
if (-not $owner) { throw "Not logged in to GitHub (gh auth login)" }
$ownerId = gh api user --jq .id
Write-Host "Account: $owner"

Step "Repository $owner/$Repo"
if (-not (Test-Path .git)) { git init -b main | Out-Null }
# commit identity for this repository only (GitHub private noreply address)
if (-not (git config user.name)) { git config user.name $owner }
if (-not (git config user.email)) { git config user.email "$ownerId+$owner@users.noreply.github.com" }
git add .
if (git status --porcelain) { git commit -m "Hunt Damage Lab: incremental scraper + web" | Out-Null }
gh repo view "$owner/$Repo" *> $null
if ($LASTEXITCODE -ne 0) {
  gh repo create $Repo --public --source . --remote origin --push
  if ($LASTEXITCODE -ne 0) { throw "Could not create the repository" }
} else {
  if (-not (git remote)) { git remote add origin "https://github.com/$owner/$Repo.git" }
  git push -u origin main
}

Step "GitHub Pages (source: GitHub Actions)"
gh api "repos/$owner/$Repo/pages" *> $null
if ($LASTEXITCODE -ne 0) { gh api -X POST "repos/$owner/$Repo/pages" -f build_type=workflow | Out-Null }

Step "Data gist (secret: unlisted, only reachable through its URL)"
$gistId = gh variable get GIST_ID --repo "$owner/$Repo" 2>$null
if (-not $gistId) {
  $tmp = Join-Path $env:TEMP "hunt-damage-lab-data.json"
  "[]" | Out-File -Encoding utf8 $tmp
  $url = gh gist create -d "Hunt Damage Lab data" $tmp
  $gistId = ($url.Trim() -split "/")[-1]
  Remove-Item $tmp
  gh variable set GIST_ID --body $gistId --repo "$owner/$Repo"
}
Write-Host "Gist: https://gist.github.com/$owner/$gistId"

Step "Token for the daily workflow (only the 'gist' scope)"
$hasSecret = (gh secret list --repo "$owner/$Repo") -match "GIST_TOKEN"
if (-not $hasSecret) {
  Start-Process "https://github.com/settings/tokens/new?scopes=gist&description=hunt-damage-lab-gist"
  $secure = Read-Host "Create the token in the page that just opened (scope: gist, no expiration or a long one) and paste it here" -AsSecureString
  $token = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
  $token | gh secret set GIST_TOKEN --repo "$owner/$Repo"
} else {
  $token = $null
}

Step "First data upload to the gist"
$env:GIST_ID = $gistId
$env:GIST_TOKEN = $(if ($token) { $token } else { gh auth token })
py -m scraper.gist push
if ($LASTEXITCODE -ne 0) { throw "Gist upload failed: check the token scope (gist)" }
Remove-Item Env:GIST_TOKEN

Step "Deploy the site pointing at the gist"
gh workflow run pages.yml --repo "$owner/$Repo"
Write-Host "`nDone. Site (ready in a minute or two): https://$owner.github.io/$Repo/" -ForegroundColor Green
Write-Host "Daily update: Actions -> 'Daily data update' (runs at 06:17 Argentina time; 'Run workflow' to try it now)."
