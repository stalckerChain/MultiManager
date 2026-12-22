const express = require('express');
const { getDatabase } = require('../db');
const { createMatrixQueries, createProfileQueries, createProjectQueries } = require('../db/queries');
const { parseAccountRanges } = require('../config/stauto0-config');

function createMatrixRouter(opts = {}) {
  const router = express.Router();
  const _parseAccountRanges = opts.parseAccountRanges || parseAccountRanges;

  function getMatrix() {
    return opts.matrixQueries || createMatrixQueries(getDatabase());
  }

  function getProfiles() {
    return opts.profileQueries || createProfileQueries(getDatabase());
  }

  function getProjects() {
    return opts.projectQueries || createProjectQueries(getDatabase());
  }

  router.get('/', (req, res) => {
    const profileList = getProfiles().getAll();
    const matrixEntries = getMatrix().getAll();

    // Read active projects from database (not filesystem)
    const activeProjects = getProjects().getActive();

    // O(1) lookups instead of Array.find (O(N)) per matrix entry
    const profileById = new Map(profileList.map(p => [p.id, p]));
    const projectByName = new Map(activeProjects.map(p => [p.name, p]));

    // Build allowed_profile_ids for each active project based on accounts config
    const projectsWithAllowed = activeProjects.map(proj => {
      let config;
      try {
        config = JSON.parse(proj.default_config || '{}');
      } catch {
        config = {};
      }
      let allowedProfileIds = profileList.map(p => p.id);

      if (config.accounts && config.accounts.length > 0) {
        const allowedNames = new Set(_parseAccountRanges(config.accounts));
        allowedProfileIds = profileList
          .filter(p => allowedNames.has(p.name))
          .map(p => p.id);
      }

      return {
        ...proj,
        allowed_profile_ids: allowedProfileIds,
      };
    });

    const enrichedMatrix = matrixEntries.map(entry => ({
      ...entry,
      profile_name: profileById.get(entry.profile_id)?.name || '',
      project_display: projectByName.get(entry.project_name)?.display_name || '',
    }));

    res.json({
      projects: projectsWithAllowed,
      // Trimmed payload: only fields the matrix GUI actually renders/searches
      // (id — row key/cells, name — column + search, number — search).
      profiles: profileList.map(p => ({ id: p.id, name: p.name, number: p.number })),
      matrix: enrichedMatrix,
    });
  });

  router.put('/', (req, res) => {
    const { entries } = req.body;
    if (!Array.isArray(entries) || entries.length === 0) {
      return res.status(400).json({ error: 'entries must be a non-empty array' });
    }
    for (const entry of entries) {
      if (!entry.project_name || entry.profile_id === undefined) {
        return res.status(400).json({ error: 'Each entry requires project_name and profile_id' });
      }
    }
    getMatrix().batchUpdate(entries);
    res.json({ updated: entries.length });
  });

  return router;
}

module.exports = { createMatrixRouter };
