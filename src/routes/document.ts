import express from 'express';
import { prisma } from '../server';
import { authenticateToken } from '../middleware/auth';
import { Role } from '@prisma/client';

const router = express.Router();

// Get all documents for a user (owned + collaborated)
router.get('/', authenticateToken, async (req, res) => {
  try {
    const userId = req.userId!;

    // Get owned documents
    const ownedDocs = await prisma.document.findMany({
      where: { ownerId: userId },
      include: {
        owner: {
          select: { id: true, name: true, email: true }
        },
        collaborators: {
          include: {
            user: {
              select: { id: true, name: true, email: true }
            }
          }
        }
      },
      orderBy: { updatedAt: 'desc' }
    });

    // Get documents user collaborates on
    const collaboratedDocs = await prisma.document.findMany({
      where: {
        collaborators: {
          some: { userId: userId }
        }
      },
      include: {
        owner: {
          select: { id: true, name: true, email: true }
        },
        collaborators: {
          include: {
            user: {
              select: { id: true, name: true, email: true }
            }
          }
        }
      },
      orderBy: { updatedAt: 'desc' }
    });

    const documents = {
      owned: ownedDocs,
      collaborated: collaboratedDocs
    };

    res.json({ documents });
  } catch (error) {
    console.error('Get documents error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Get a single document
router.get('/:id', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.userId!;

    const document = await prisma.document.findUnique({
      where: { id },
      include: {
        owner: {
          select: { id: true, name: true, email: true }
        },
        collaborators: {
          include: {
            user: {
              select: { id: true, name: true, email: true }
            }
          }
        }
      }
    });

    if (!document) {
      return res.status(404).json({ error: 'Document not found' });
    }

    // Check if user has access
    const hasAccess = document.ownerId === userId || 
      document.collaborators.some(collab => collab.userId === userId) ||
      document.isPublic;

    if (!hasAccess) {
      return res.status(403).json({ error: 'Access denied' });
    }

    // Get user's role
    let userRole = 'OWNER';
    if (document.ownerId !== userId) {
      const collaboration = document.collaborators.find(collab => collab.userId === userId);
      userRole = collaboration?.role || 'VIEWER';
    }

    res.json({ 
      document: {
        ...document,
        userRole
      }
    });
  } catch (error) {
    console.error('Get document error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Create a new document
router.post('/', authenticateToken, async (req, res) => {
  try {
    const { title, content = '', isPublic = false } = req.body;
    const userId = req.userId!;

    if (!title) {
      return res.status(400).json({ error: 'Title is required' });
    }

    const document = await prisma.document.create({
      data: {
        title,
        content,
        isPublic,
        ownerId: userId
      },
      include: {
        owner: {
          select: { id: true, name: true, email: true }
        },
        collaborators: {
          include: {
            user: {
              select: { id: true, name: true, email: true }
            }
          }
        }
      }
    });

    res.status(201).json({ document });
  } catch (error) {
    console.error('Create document error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Update a document
router.patch('/:id', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const { title, content, isPublic } = req.body;
    const userId = req.userId!;

    // Check if user has edit permission
    const document = await prisma.document.findUnique({
      where: { id },
      include: {
        collaborators: true
      }
    });

    if (!document) {
      return res.status(404).json({ error: 'Document not found' });
    }

    const canEdit = document.ownerId === userId || 
      document.collaborators.some(collab => 
        collab.userId === userId && 
        (collab.role === Role.EDITOR || collab.role === Role.ADMIN)
      );

    if (!canEdit) {
      return res.status(403).json({ error: 'Permission denied' });
    }

    const updatedDocument = await prisma.document.update({
      where: { id },
      data: {
        ...(title && { title }),
        ...(content !== undefined && { content }),
        ...(isPublic !== undefined && { isPublic })
      },
      include: {
        owner: {
          select: { id: true, name: true, email: true }
        },
        collaborators: {
          include: {
            user: {
              select: { id: true, name: true, email: true }
            }
          }
        }
      }
    });

    res.json({ document: updatedDocument });
  } catch (error) {
    console.error('Update document error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Delete a document
router.delete('/:id', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.userId!;

    const document = await prisma.document.findUnique({
      where: { id }
    });

    if (!document) {
      return res.status(404).json({ error: 'Document not found' });
    }

    // Only owner can delete
    if (document.ownerId !== userId) {
      return res.status(403).json({ error: 'Only document owner can delete' });
    }

    await prisma.document.delete({
      where: { id }
    });

    res.json({ message: 'Document deleted successfully' });
  } catch (error) {
    console.error('Delete document error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Add collaborator to document
router.post('/:id/collaborators', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const { email, role = Role.VIEWER } = req.body;
    const userId = req.userId!;

    if (!email) {
      return res.status(400).json({ error: 'Email is required' });
    }

    // Check if document exists and user is owner
    const document = await prisma.document.findUnique({
      where: { id }
    });

    if (!document) {
      return res.status(404).json({ error: 'Document not found' });
    }

    if (document.ownerId !== userId) {
      return res.status(403).json({ error: 'Only document owner can add collaborators' });
    }

    // Find user by email
    const collaboratorUser = await prisma.user.findUnique({
      where: { email }
    });

    if (!collaboratorUser) {
      return res.status(404).json({ error: 'User not found' });
    }

    // Check if already collaborator
    const existingCollaboration = await prisma.collaboration.findUnique({
      where: {
        userId_documentId: {
          userId: collaboratorUser.id,
          documentId: id
        }
      }
    });

    if (existingCollaboration) {
      return res.status(409).json({ error: 'User is already a collaborator' });
    }

    // Add collaboration
    const collaboration = await prisma.collaboration.create({
      data: {
        userId: collaboratorUser.id,
        documentId: id,
        role: role as Role
      },
      include: {
        user: {
          select: { id: true, name: true, email: true }
        }
      }
    });

    res.status(201).json({ collaboration });
  } catch (error) {
    console.error('Add collaborator error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Remove collaborator
router.delete('/:id/collaborators/:collaboratorId', authenticateToken, async (req, res) => {
  try {
    const { id, collaboratorId } = req.params;
    const userId = req.userId!;

    // Check if document exists and user is owner
    const document = await prisma.document.findUnique({
      where: { id }
    });

    if (!document) {
      return res.status(404).json({ error: 'Document not found' });
    }

    if (document.ownerId !== userId) {
      return res.status(403).json({ error: 'Only document owner can remove collaborators' });
    }

    await prisma.collaboration.delete({
      where: {
        userId_documentId: {
          userId: collaboratorId,
          documentId: id
        }
      }
    });

    res.json({ message: 'Collaborator removed successfully' });
  } catch (error) {
    console.error('Remove collaborator error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;