/**
 * MCP protocol surface: initialize, tools/list, resources, prompts.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { INSTRUCTIONS } from '../../src/server.js';
import { AWARD_TYPES, COVID_RESPONSE, FUNDING_MECHANISMS, PROJECT_SORT_FIELDS } from '../../src/schemas/criteria.js';
import { SEARCH_GUIDE } from '../../src/resources.js';
import { createTestServer, REPO_ROOT } from './helpers.js';

const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));

const TOOL_NAMES = ['search_awards', 'summarize_awards', 'get_project', 'search_pis', 'get_publications'];

describe('MCP server surface', () => {
  let t;
  let tools;

  beforeAll(async () => {
    t = await createTestServer({ listTools: false });
    ({ tools } = await t.client.listTools());
  });

  afterAll(async () => {
    await t.close();
  });

  describe('initialize', () => {
    it('reports server name, title and the package version', () => {
      const info = t.client.getServerVersion();
      expect(info).toMatchObject({ name: 'nih-reporter-mcp', version: pkg.version, title: 'NIH RePORTER' });
      expect(info.name).toBe(pkg.name);
    });

    it('returns the instructions, which mention every tool and the search guide resource', () => {
      const instructions = t.client.getInstructions();
      expect(instructions).toBe(INSTRUCTIONS);
      for (const name of TOOL_NAMES) expect(instructions).toContain(name);
      expect(instructions).toContain('nih-reporter://guide/search');
    });

    it('advertises tools, resources, prompts and logging capabilities', () => {
      const caps = t.client.getServerCapabilities();
      expect(caps).toHaveProperty('tools');
      expect(caps).toHaveProperty('resources');
      expect(caps).toHaveProperty('prompts');
      expect(caps).toHaveProperty('logging');
    });

    it('answers ping and makes no API requests just to start up', async () => {
      await expect(t.client.ping()).resolves.toBeDefined();
      expect(t.requests).toHaveLength(0);
    });
  });

  describe('tools/list', () => {
    it('lists exactly the five tools', () => {
      expect(tools.map((tool) => tool.name).sort()).toEqual([...TOOL_NAMES].sort());
    });

    it.each(TOOL_NAMES)('%s has a title, a description and read-only/idempotent/open-world annotations', (name) => {
      const tool = tools.find((x) => x.name === name);
      expect(typeof tool.title).toBe('string');
      expect(tool.title.length).toBeGreaterThan(3);
      expect(typeof tool.description).toBe('string');
      expect(tool.description.length).toBeGreaterThan(80);
      expect(tool.annotations).toEqual({ readOnlyHint: true, idempotentHint: true, openWorldHint: true });
    });

    it.each(TOOL_NAMES)('%s has a strict object inputSchema and an object outputSchema', (name) => {
      const tool = tools.find((x) => x.name === name);
      expect(tool.inputSchema.type).toBe('object');
      expect(tool.inputSchema.additionalProperties).toBe(false);
      if (tool.inputSchema.properties.criteria) {
        expect(tool.inputSchema.properties.criteria.type).toBe('object');
        expect(tool.inputSchema.properties.criteria.additionalProperties).toBe(false);
      }
      if (tool.inputSchema.properties.pagination) {
        expect(tool.inputSchema.properties.pagination.additionalProperties).toBe(false);
      }
      expect(tool.outputSchema).toBeDefined();
      expect(tool.outputSchema.type).toBe('object');
      expect(Object.keys(tool.outputSchema.properties).length).toBeGreaterThan(0);
    });

    it('declares required root arguments', () => {
      const req = (name) => tools.find((x) => x.name === name).inputSchema.required ?? [];
      expect(req('search_awards')).toContain('criteria');
      expect(req('summarize_awards')).toContain('criteria');
      expect(req('get_publications')).toContain('criteria');
      // get_project / search_pis: alternatives are enforced by refinements, so nothing is required.
      expect(req('get_project')).not.toContain('project_number');
      expect(req('search_pis')).not.toContain('pi_name');
    });

    it('nested criteria objects are strict too (text_search, award_amount_range, date ranges, spending_categories)', () => {
      const criteria = tools.find((x) => x.name === 'search_awards').inputSchema.properties.criteria.properties;
      for (const key of ['text_search', 'award_amount_range', 'project_start_date', 'spending_categories']) {
        expect(criteria[key].additionalProperties, key).toBe(false);
      }
    });

    it('exposes only the verified sort fields and the code enums', () => {
      const props = tools.find((x) => x.name === 'search_awards').inputSchema.properties;
      expect(props.sort.properties.field.enum).toEqual(Object.keys(PROJECT_SORT_FIELDS));
      expect(props.sort.properties.field.enum).not.toContain('project_num');
      expect(props.sort.properties.field.enum).not.toContain('project_title');
      expect(props.criteria.properties.funding_mechanism.items.enum).toEqual(Object.keys(FUNDING_MECHANISMS));
      expect(props.criteria.properties.covid_response.items.enum).toEqual(Object.keys(COVID_RESPONSE));
      expect(props.detail.enum).toEqual(['summary', 'full']);
    });

    it('output schemas describe the documented top-level result keys', () => {
      const out = (name) => Object.keys(tools.find((x) => x.name === name).outputSchema.properties);
      expect(out('search_awards')).toEqual(expect.arrayContaining(['meta', 'request', 'results']));
      expect(out('summarize_awards')).toEqual(expect.arrayContaining(['meta', 'request', 'totals', 'groups']));
      expect(out('get_project')).toEqual(expect.arrayContaining(['project', 'fiscal_year_history', 'notes']));
      expect(out('search_pis')).toEqual(expect.arrayContaining(['meta', 'request', 'investigators']));
      expect(out('get_publications')).toEqual(expect.arrayContaining(['meta', 'request', 'publications']));
    });

    it('calling an unknown tool returns an error, not a crash', async () => {
      const result = await t.client.callTool({ name: 'no_such_tool', arguments: {} }).catch((error) => ({ thrown: error }));
      if (result.thrown) expect(String(result.thrown.message)).toMatch(/no_such_tool/);
      else {
        expect(result.isError).toBe(true);
        expect(result.content[0].text).toMatch(/no_such_tool.*not found/);
      }
      expect(t.requests).toHaveLength(0);
    });
  });

  describe('resources', () => {
    it('lists the search guide and the code reference', async () => {
      const { resources } = await t.client.listResources();
      const byUri = Object.fromEntries(resources.map((r) => [r.uri, r]));
      expect(Object.keys(byUri).sort()).toEqual(['nih-reporter://guide/search', 'nih-reporter://reference/codes']);
      expect(byUri['nih-reporter://guide/search']).toMatchObject({ mimeType: 'text/markdown', title: expect.any(String) });
      expect(byUri['nih-reporter://reference/codes']).toMatchObject({ mimeType: 'application/json', title: expect.any(String) });
    });

    it('reads the search guide as markdown', async () => {
      const { contents } = await t.client.readResource({ uri: 'nih-reporter://guide/search' });
      expect(contents).toHaveLength(1);
      expect(contents[0]).toMatchObject({ uri: 'nih-reporter://guide/search', mimeType: 'text/markdown' });
      expect(contents[0].text).toBe(SEARCH_GUIDE);
      expect(contents[0].text).toMatch(/^# NIH RePORTER search guide/);
      expect(contents[0].text).toContain('15,000');
    });

    it('reads the code reference as JSON containing every funding mechanism, award type, COVID code and sort field', async () => {
      const { contents } = await t.client.readResource({ uri: 'nih-reporter://reference/codes' });
      expect(contents[0]).toMatchObject({ uri: 'nih-reporter://reference/codes', mimeType: 'application/json' });
      const codes = JSON.parse(contents[0].text);
      expect(Object.keys(codes.funding_mechanism).sort()).toEqual(Object.keys(FUNDING_MECHANISMS).sort());
      expect(codes.funding_mechanism).toEqual(FUNDING_MECHANISMS);
      expect(codes.award_types).toEqual(AWARD_TYPES);
      expect(codes.covid_response).toEqual(COVID_RESPONSE);
      expect(codes.sort_fields).toEqual(Object.keys(PROJECT_SORT_FIELDS));
      expect(codes.agencies_examples).toHaveProperty('NIMH');
      expect(codes.common_activity_codes).toHaveProperty('R01');
    });

    it('rejects an unknown resource URI', async () => {
      await expect(t.client.readResource({ uri: 'nih-reporter://nope' })).rejects.toThrow();
    });
  });

  describe('prompts', () => {
    it('lists the three workflow prompts with their arguments', async () => {
      const { prompts } = await t.client.listPrompts();
      const byName = Object.fromEntries(prompts.map((p) => [p.name, p]));
      expect(Object.keys(byName).sort()).toEqual(['institution_funding_overview', 'investigator_portfolio', 'research_topic_landscape']);
      const args = (name) => Object.fromEntries(byName[name].arguments.map((a) => [a.name, Boolean(a.required)]));
      expect(args('investigator_portfolio')).toEqual({ pi_name: true, organization: false });
      expect(args('institution_funding_overview')).toEqual({ organization: true, fiscal_year: true });
      expect(args('research_topic_landscape')).toEqual({ topic: true, fiscal_years: false });
      for (const p of prompts) expect(p.title).toEqual(expect.any(String));
    });

    it('investigator_portfolio interpolates the name and optional organization', async () => {
      const withOrg = await t.client.getPrompt({ name: 'investigator_portfolio', arguments: { pi_name: 'Jane Smith', organization: 'UNIVERSITY OF NEW MEXICO' } });
      expect(withOrg.messages).toHaveLength(1);
      expect(withOrg.messages[0].role).toBe('user');
      expect(withOrg.messages[0].content.type).toBe('text');
      expect(withOrg.messages[0].content.text).toContain('Jane Smith at UNIVERSITY OF NEW MEXICO');
      expect(withOrg.messages[0].content.text).toContain('search_pis');
      expect(withOrg.messages[0].content.text).toContain('summarize_awards');

      const withoutOrg = await t.client.getPrompt({ name: 'investigator_portfolio', arguments: { pi_name: 'Jane Smith' } });
      expect(withoutOrg.messages[0].content.text).toContain('portfolio for Jane Smith.');
    });

    it('institution_funding_overview turns the fiscal year into a numeric criteria value', async () => {
      const res = await t.client.getPrompt({ name: 'institution_funding_overview', arguments: { organization: 'UNIVERSITY OF NEW MEXICO', fiscal_year: '2024' } });
      const text = res.messages[0].content.text;
      expect(text).toContain('fiscal year 2024');
      expect(text).toContain('org_names: ["UNIVERSITY OF NEW MEXICO"], fiscal_years: [2024]');
    });

    it('research_topic_landscape includes fiscal years only when given', async () => {
      const a = await t.client.getPrompt({ name: 'research_topic_landscape', arguments: { topic: 'wildfire smoke', fiscal_years: '2023,2024' } });
      expect(a.messages[0].content.text).toContain('"wildfire smoke" in fiscal years 2023,2024');
      expect(a.messages[0].content.text).toContain('fiscal_years [2023,2024]');
      const b = await t.client.getPrompt({ name: 'research_topic_landscape', arguments: { topic: 'wildfire smoke' } });
      expect(b.messages[0].content.text).not.toContain('fiscal_years');
    });

    it('rejects a prompt call missing a required argument', async () => {
      await expect(t.client.getPrompt({ name: 'investigator_portfolio', arguments: {} })).rejects.toThrow(/pi_name|Invalid/i);
    });
  });
});
