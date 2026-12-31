import { describe, expect, it } from "vitest";

import { isPipelineFile } from "../src/pipeline-files.js";

describe("pipeline files", () => {
	it("counts a pipeline's own file and every file below a pipeline directory", () => {
		expect(isPipelineFile(".gitlab-ci.yml")).toBe(true);
		expect(isPipelineFile(".github/workflows/deploy.yml")).toBe(true);
		expect(isPipelineFile(".circleci/continue/config.yml")).toBe(true);
	});

	it("counts the files of other CI services", () => {
		expect(isPipelineFile(".travis.yml")).toBe(true);
		expect(isPipelineFile(".buildkite/pipeline.yml")).toBe(true);
		expect(isPipelineFile("azure-pipelines.yaml")).toBe(true);
	});

	it("counts what a pipeline runs without being one", () => {
		expect(isPipelineFile(".github/actions/setup/action.yml")).toBe(true);
		expect(isPipelineFile(".gitlab/ci/build.yml")).toBe(true);
		expect(isPipelineFile("netlify.toml")).toBe(true);
		expect(isPipelineFile("vercel.json")).toBe(true);
	});

	it("leaves out a path that only starts with a pipeline's name", () => {
		expect(isPipelineFile(".gitlab-ci.yml.bak")).toBe(false);
		expect(isPipelineFile(".github/workflows-old/deploy.yml")).toBe(false);
	});

	it("leaves out a pipeline path below another directory, which no host runs", () => {
		expect(isPipelineFile("docs/.github/workflows/deploy.yml")).toBe(false);
		expect(isPipelineFile("tools/Jenkinsfile")).toBe(false);
	});
});
