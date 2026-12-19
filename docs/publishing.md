# Publish File Browser Plus to Visual Studio Marketplace

The [Release VSIX workflow](../.github/workflows/release.yml) tests and packages the extension, attaches the VSIX to a GitHub Release, then publishes that same file as `kgraph-ai.file-browser-plus` using OpenID Connect (OIDC). The publisher and repository are already connected. To ship an update, go to [Publish a version](#3-publish-a-version). [VS Code publishing guide](https://code.visualstudio.com/api/working-with-extensions/publishing-extension#publish-with-github-actions-and-trusted-publishing)

## 1. Trusted Publishing settings

1. In the GitHub repository, open **Settings → Environments → New environment** and create `marketplace`. Under **Deployment branches and tags**, choose **Selected branches and tags**. Add a **Tag** rule for `v*` and a **Branch** rule for `main` to allow both release methods below. [GitHub deployment environments](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)
2. Sign in with a Microsoft account that can manage the existing `kgraph-ai` publisher. If you need access, ask its owner to add your account. The publisher ID must match `publisher` in the [extension manifest](../package.json). [Manage kgraph-ai](https://marketplace.visualstudio.com/manage/publishers/kgraph-ai)
3. Under **kgraph-ai → Trusted Publishing → Create**, enter the following values and save the policy. For a private repository, complete the first successful OIDC exchange within 48 hours of creating the policy. [Microsoft Trusted Publishing instructions](https://learn.microsoft.com/en-us/azure/devops/extend/publish/overview?view=azure-devops#publish-with-oidc-trusted-publishing)

| Policy field | Value |
| --- | --- |
| Policy name | `File Browser Plus release` |
| Repository owner | `lixuanxian` |
| Repository | `file-browser-plus` |
| Workflow | `release.yml` |
| Environment | `marketplace` |

## 2. How the release workflow uses OIDC

The `release` job resolves the version, runs the tests and attaches `file-browser-plus-<version>.vsix` to the GitHub Release. The `marketplace` job waits for it, reads the version from the job output and downloads that exact asset. The GitHub environment and the Marketplace policy both use the name `marketplace`. [Release workflow](../.github/workflows/release.yml) · [Publisher policies](https://marketplace.visualstudio.com/manage/publishers/kgraph-ai/trustedpublishing)

Only the `marketplace` job has `id-token: write`. It runs the repository's locked version of `vsce` with `publish --oidc --packagePath` to exchange the GitHub identity for a short-lived Marketplace credential and upload the downloaded VSIX. No repository secret is required. [GitHub OIDC permissions](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-cloud-providers#adding-permissions-settings)

## 3. Publish a version

Choose one trigger per version. Use a stable version such as `1.2.3`. For an update, choose a version higher than the one already on Marketplace.

| Trigger | How to release | How the workflow selects the version |
| --- | --- | --- |
| Push a tag | Commit the new version in the manifest and lockfile to `main`, run `git tag v1.2.3`, then `git push origin v1.2.3`. Substitute your release version in both commands. | The tag must match the committed `package.json` version. |
| Run from GitHub | Set the desired version in `package.json` (for example, `npm version 1.2.3 --no-git-tag-version`), then commit any manifest and lockfile changes to `main`. Open **Actions → Release VSIX → Run workflow**, select `main` and run it. | The workflow reads `package.json` and creates the corresponding tag if needed. An existing tag must point to the selected commit. |

In **Actions → Release VSIX**, check that both **release** and **Publish to Marketplace** succeeded. Confirm that the GitHub Release contains `file-browser-plus-<version>.vsix`. After Marketplace validation completes, check the version on the extension listing or search for `@id:kgraph-ai.file-browser-plus` in VS Code's Extensions view. [GitHub Releases](https://github.com/lixuanxian/file-browser-plus/releases) · [Marketplace listing](https://marketplace.visualstudio.com/items?itemName=kgraph-ai.file-browser-plus)

The build job records the SHA-256 digest of the packaged VSIX. The Marketplace job checks the downloaded asset against that digest before publishing.

## If a release fails

| Symptom | What to check |
| --- | --- |
| OIDC token request or exchange fails | Check `id-token: write` on the Marketplace job. Compare the repository owner, repository, workflow filename and environment against the policy under `kgraph-ai`. |
| GitHub Release exists, Marketplace job failed | Check the publisher portal for the version first. If it is absent, fix the cause and select **Re-run jobs → Re-run failed jobs** on the original run. This reuses the existing release asset. A rerun uses the original workflow revision. [GitHub job retries](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs) |
| The workflow needs a code fix after the GitHub Release exists | To finish publishing the existing, verified build, download its VSIX from GitHub Releases. Under `kgraph-ai`, choose **New extension → Visual Studio Code** for a first listing or **Update** on the existing extension, and upload that file. Use a new version for a changed build. [Marketplace publisher management](https://marketplace.visualstudio.com/manage) |
| Marketplace reports that the version already exists | Check that version in the publisher portal. To release different contents, publish the next version. |
