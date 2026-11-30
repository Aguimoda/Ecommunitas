/**
 * @fileoverview Tests de integración para el módulo de Items
 * 
 * Estos tests verifican el funcionamiento completo de los endpoints
 * de items incluyendo autenticación, base de datos y validaciones.
 * Utilizan MongoDB en memoria para aislamiento completo.
 */

// Configurar entorno de pruebas
process.env.NODE_ENV = 'test';

const request = require('supertest');
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');
const app = require('../dist/src/server').default;
const User = require('../dist/src/models/User').default;
const Item = require('../dist/src/models/Item').default;

// Configuración de base de datos en memoria
let mongoServer;

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  const mongoUri = mongoServer.getUri();
  await mongoose.connect(mongoUri);
  
  // Ensure indexes are created for the in-memory database
  await Item.createIndexes();
  await User.createIndexes();
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer.stop();
});

beforeEach(async () => {
  // Limpiar colecciones antes de cada test
  await User.deleteMany({});
  await Item.deleteMany({});
});

describe('Items Integration Tests', () => {
  let authToken;
  let testUser;
  let testItem;

  beforeEach(async () => {
    // Crear usuario de prueba
    testUser = {
      name: 'Usuario Test',
      email: 'test@example.com',
      password: 'Password123!',
      location: {
        type: 'Point',
        coordinates: [-3.7038, 40.4168] // Madrid
      }
    };

    // Registrar usuario y obtener token
    const userResponse = await request(app)
      .post('/api/v1/auth/register')
      .send(testUser);

    authToken = userResponse.body.token;

    // Datos de artículo de prueba
    testItem = {
      title: 'Libro de Programación',
      description: 'Libro sobre JavaScript y Node.js en excelente estado',
      category: 'books',
      condition: 'good',
      location: 'Madrid, Spain',
      coordinates: {
        type: 'Point',
        coordinates: [-3.7038, 40.4168],
        enabled: true
      },
      images: ['https://example.com/image1.jpg']
    };
  });

  describe('POST /api/v1/items', () => {
    it('should create item with valid authentication', async () => {
      const response = await request(app)
        .post('/api/v1/items')
        .set('Authorization', `Bearer ${authToken}`)
        .send(testItem);

      expect(response.statusCode).toBe(201);
      expect(response.body.success).toBe(true);
      expect(response.body.data.title).toBe(testItem.title);
      expect(response.body.data.user).toBeDefined();

      // Verificar en base de datos
      const savedItem = await Item.findById(response.body.data._id);
      expect(savedItem.title).toBe(testItem.title);
      expect(savedItem.description).toBe(testItem.description);
    });

    it('should reject item creation without authentication', async () => {
      const response = await request(app)
        .post('/api/v1/items')
        .send(testItem);

      expect(response.statusCode).toBe(401);
      expect(response.body.success).toBe(false);
    });

    it('should validate required fields', async () => {
      const invalidItem = {
        description: 'Solo descripción sin título'
      };

      const response = await request(app)
        .post('/api/v1/items')
        .set('Authorization', `Bearer ${authToken}`)
        .send(invalidItem);

      expect(response.statusCode).toBe(400);
      expect(response.body.success).toBe(false);
    });
  });

  describe('GET /api/v1/items', () => {
    beforeEach(async () => {
      // Crear varios items de prueba
      const items = [
        { ...testItem, title: 'Item 1' },
        { ...testItem, title: 'Item 2', category: 'electronics' },
        { ...testItem, title: 'Item 3', condition: 'like_new' }
      ];

      for (const item of items) {
        await request(app)
          .post('/api/v1/items')
          .set('Authorization', `Bearer ${authToken}`)
          .send(item);
      }
    });

    it('should get all items with pagination', async () => {
      const response = await request(app)
        .get('/api/v1/items?page=1&limit=2');

      expect(response.statusCode).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data).toHaveLength(2);
      expect(response.body.pagination.page).toBe(1);
      expect(response.body.pagination.limit).toBe(2);
      expect(response.body.pagination.total).toBe(3);
    });

    it('should filter items by category', async () => {
      const response = await request(app)
        .get('/api/v1/items?category=electronics');

      expect(response.statusCode).toBe(200);
      expect(response.body.data).toHaveLength(1);
      expect(response.body.data[0].category).toBe('electronics');
    });

    it('should sort items by creation date', async () => {
      const response = await request(app)
        .get('/api/v1/items?sort=recent');

      expect(response.statusCode).toBe(200);
      expect(response.body.data).toHaveLength(3);
      
      // Verificar orden descendente por fecha
      const dates = response.body.data.map(item => new Date(item.createdAt));
      for (let i = 1; i < dates.length; i++) {
        expect(dates[i-1].getTime()).toBeGreaterThanOrEqual(dates[i].getTime());
      }
    });
  });

  describe('Campos que el usuario no puede escribir', () => {
    const ajenos = () => ({
      moderationStatus: 'approved',
      user: new mongoose.Types.ObjectId().toString(),
      imageUrls: ['https://res.cloudinary.com/x/image/upload/v1/items/ajena.jpg'],
      imagePublicIds: ['items/ajena']
    });

    const comprobar = async (id) => {
      const guardado = await Item.findById(id);
      const dueño = await User.findOne({ email: 'test@example.com' });
      expect(guardado.moderationStatus).toBe('pending');
      expect(guardado.user.toString()).toBe(dueño.id);
      expect(guardado.imageUrls).toHaveLength(0);
      expect(guardado.imagePublicIds).toHaveLength(0);
    };

    it('los ignora al crear', async () => {
      const res = await request(app)
        .post('/api/v1/items')
        .set('Authorization', `Bearer ${authToken}`)
        .send({ ...testItem, ...ajenos() });
      expect(res.statusCode).toBe(201);
      await comprobar(res.body.data._id);
    });

    it('los ignora al editar, también como imágenes existentes', async () => {
      const creado = await request(app)
        .post('/api/v1/items')
        .set('Authorization', `Bearer ${authToken}`)
        .send(testItem);
      const res = await request(app)
        .put(`/api/v1/items/${creado.body.data._id}`)
        .set('Authorization', `Bearer ${authToken}`)
        .send({
          title: 'Título nuevo',
          ...ajenos(),
          existingImages: JSON.stringify(ajenos().imageUrls),
          existingImagePublicIds: JSON.stringify(ajenos().imagePublicIds)
        });
      expect(res.statusCode).toBe(200);
      expect(res.body.data.title).toBe('Título nuevo');
      await comprobar(creado.body.data._id);
    });
  });

  describe('Datos que no deben salir', () => {
    let itemId;

    beforeEach(async () => {
      const res = await request(app)
        .post('/api/v1/items')
        .set('Authorization', `Bearer ${authToken}`)
        .send(testItem);
      itemId = res.body.data._id;
    });

    it('no muestra el correo del dueño en listado, detalle ni búsqueda', async () => {
      for (const url of ['/api/v1/items', `/api/v1/items/${itemId}`, '/api/v1/items/search']) {
        const res = await request(app).get(url);
        expect(res.statusCode).toBe(200);
        expect(JSON.stringify(res.body)).not.toContain('test@example.com');
      }
    });

    it('no permite ver rechazados aunque se pidan', async () => {
      await Item.updateOne({ _id: itemId }, { moderationStatus: 'rejected' });
      for (const url of ['/api/v1/items', '/api/v1/items?moderationStatus=rejected', '/api/v1/items/search']) {
        const res = await request(app).get(url);
        expect(res.body.data).toHaveLength(0);
      }
    });

    it('solo permite el CORS del frontend propio', async () => {
      const ajeno = await request(app).get('/api/v1/items').set('Origin', 'https://ajeno.example');
      expect(ajeno.headers['access-control-allow-origin']).toBeUndefined();
      const propio = await request(app).get('/api/v1/items').set('Origin', 'http://localhost:3000');
      expect(propio.headers['access-control-allow-origin']).toBe('http://localhost:3000');
    });
  });

  describe('GET /api/v1/items/:id', () => {
    let itemId;

    beforeEach(async () => {
      const response = await request(app)
        .post('/api/v1/items')
        .set('Authorization', `Bearer ${authToken}`)
        .send(testItem);
      
      itemId = response.body.data._id;
    });

    it('should get item by valid ID', async () => {
      const response = await request(app)
        .get(`/api/v1/items/${itemId}`);

      expect(response.statusCode).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data._id).toBe(itemId);
      expect(response.body.data.user.name).toBe(testUser.name);
    });

    it('should return 404 for non-existent item', async () => {
      const fakeId = new mongoose.Types.ObjectId();
      const response = await request(app)
        .get(`/api/v1/items/${fakeId}`);

      expect(response.statusCode).toBe(404);
      expect(response.body.success).toBe(false);
    });
  });

  describe('PUT /api/v1/items/:id', () => {
    let itemId;

    beforeEach(async () => {
      const response = await request(app)
        .post('/api/v1/items')
        .set('Authorization', `Bearer ${authToken}`)
        .send(testItem);
      
      itemId = response.body.data._id;
    });

    it('should update own item', async () => {
      const updateData = {
        title: 'Título Actualizado',
        description: 'Descripción actualizada'
      };

      const response = await request(app)
        .put(`/api/v1/items/${itemId}`)
        .set('Authorization', `Bearer ${authToken}`)
        .send(updateData);

      expect(response.statusCode).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data.title).toBe(updateData.title);
      expect(response.body.data.description).toBe(updateData.description);

      // Verificar en base de datos
      const updatedItem = await Item.findById(itemId);
      expect(updatedItem.title).toBe(updateData.title);
    });

    it('should reject update without authentication', async () => {
      const updateData = { title: 'Título Actualizado' };

      const response = await request(app)
        .put(`/api/v1/items/${itemId}`)
        .send(updateData);

      expect(response.statusCode).toBe(401);
      expect(response.body.success).toBe(false);
    });
  });

  describe('DELETE /api/v1/items/:id', () => {
    let itemId;

    beforeEach(async () => {
      const response = await request(app)
        .post('/api/v1/items')
        .set('Authorization', `Bearer ${authToken}`)
        .send(testItem);
      
      itemId = response.body.data._id;
    });

    it('should delete own item', async () => {
      const response = await request(app)
        .delete(`/api/v1/items/${itemId}`)
        .set('Authorization', `Bearer ${authToken}`);

      expect(response.statusCode).toBe(200);
      expect(response.body.success).toBe(true);

      // Verificar eliminación en base de datos
      const deletedItem = await Item.findById(itemId);
      expect(deletedItem).toBeNull();
    });

    it('should reject deletion without authentication', async () => {
      const response = await request(app)
        .delete(`/api/v1/items/${itemId}`);

      expect(response.statusCode).toBe(401);
      expect(response.body.success).toBe(false);

      // Verificar que el item sigue existiendo
      const item = await Item.findById(itemId);
      expect(item).toBeTruthy();
    });
  });

  describe('GET /api/v1/items/search', () => {
    beforeEach(async () => {
      // Crear items con diferentes títulos para búsqueda
      const searchItems = [
        { ...testItem, title: 'Libro de JavaScript', description: 'Programación web' },
      { ...testItem, title: 'Curso de Python', description: 'Aprendizaje automático' },
      { ...testItem, title: 'Manual de React', description: 'Frontend moderno' }
      ];

      for (const item of searchItems) {
        await request(app)
          .post('/api/v1/items')
          .set('Authorization', `Bearer ${authToken}`)
          .send(item);
      }
    });

    it('should search items by title', async () => {
      const response = await request(app)
        .get('/api/v1/items/search?q=JavaScript');

      expect(response.statusCode).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.data).toHaveLength(1);
      expect(response.body.data[0].title).toContain('JavaScript');
    });

    it('should search items by description', async () => {
      const response = await request(app)
        .get('/api/v1/items/search?q=programación');

      expect(response.statusCode).toBe(200);
      expect(response.body.data.length).toBeGreaterThan(0);
    });

    it('should return empty results for non-matching search', async () => {
      const response = await request(app)
        .get('/api/v1/items/search?q=inexistente');

      expect(response.statusCode).toBe(200);
      expect(response.body.data).toHaveLength(0);
    });
  });
});