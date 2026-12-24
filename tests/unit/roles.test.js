// Which role counts on a board, for every mix of workspace role, role set on the board and share link.
import { describe, it, expect } from 'vitest';
import { ROLES, roleOnBoard } from '@mirro/shared';

const NONE = null;
const WITH_NONE = [NONE, ...ROLES];
const LINK_ROLES = ['viewer', 'commenter', 'editor'];

describe('role on a board', () => {
  it('a workspace owner owns every board', () => {
    for (const boardRole of WITH_NONE) {
      for (const viaLink of [true, false]) expect(roleOnBoard({ workspaceRole: 'owner', boardRole, viaLink })).toBe('owner');
    }
  });

  it('for everyone else, the role set on the board counts, weaker or stronger', () => {
    for (const workspaceRole of [NONE, 'viewer', 'commenter', 'editor']) {
      for (const boardRole of ROLES) expect(roleOnBoard({ workspaceRole, boardRole, viaLink: false })).toBe(boardRole);
      expect(roleOnBoard({ workspaceRole, boardRole: NONE })).toBe(workspaceRole);
    }
  });

  it('a share link adds to the workspace role and never lowers it', () => {
    const table = {
      // workspace role: [with a viewer link, a commenter link, an editor link]
      none: ['viewer', 'commenter', 'editor'],
      viewer: ['viewer', 'commenter', 'editor'],
      commenter: ['commenter', 'commenter', 'editor'],
      editor: ['editor', 'editor', 'editor'],
    };
    for (const [workspace, expected] of Object.entries(table)) {
      const workspaceRole = workspace === 'none' ? NONE : workspace;
      expect(LINK_ROLES.map((boardRole) => roleOnBoard({ workspaceRole, boardRole, viaLink: true })), workspace).toEqual(expected);
    }
  });
});
