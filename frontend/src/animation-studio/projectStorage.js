import { deserializeProject, serializeProject } from './AnimationEngine'

const DB_NAME = 'yogatik-animation-production'
const DB_VERSION = 2
let databasePromise

function openDatabase() {
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('This browser does not provide local project storage.'))
  if (databasePromise) return databasePromise
  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const database = request.result
      if (!database.objectStoreNames.contains('projects')) database.createObjectStore('projects', { keyPath: 'id' })
      if (!database.objectStoreNames.contains('meta')) database.createObjectStore('meta', { keyPath: 'key' })
      if (!database.objectStoreNames.contains('versions')) database.createObjectStore('versions', { keyPath: 'id' })
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error || new Error('Animation project storage could not be opened.'))
    request.onblocked = () => reject(new Error('Close other Yogatik tabs to finish opening animation project storage.'))
  }).catch(error => {
    databasePromise = null
    throw error
  })
  return databasePromise
}

export async function saveAnimationProject(project) {
  const database = await openDatabase()
  const transaction = database.transaction(['projects', 'meta'], 'readwrite')
  transaction.objectStore('projects').put({ id: project.id, name: project.name, updatedAt: Date.now(), envelope: serializeProject(project) })
  transaction.objectStore('meta').put({ key: 'lastProjectId', value: project.id })
  await new Promise((resolve, reject) => {
    transaction.oncomplete = resolve
    transaction.onerror = () => reject(transaction.error || new Error('Animation project could not be saved.'))
    transaction.onabort = () => reject(transaction.error || new Error('Animation project save was interrupted.'))
  })
}

export async function loadAnimationProject(id) {
  if (!id) return null
  const database = await openDatabase()
  const row = await new Promise((resolve, reject) => {
    const request = database.transaction('projects', 'readonly').objectStore('projects').get(id)
    request.onsuccess = () => resolve(request.result || null)
    request.onerror = () => reject(request.error || new Error('Saved animation project could not be read.'))
  })
  return row?.envelope ? deserializeProject(row.envelope) : null
}

export async function loadLastAnimationProject() {
  const database = await openDatabase()
  const id = await new Promise((resolve, reject) => {
    const request = database.transaction('meta', 'readonly').objectStore('meta').get('lastProjectId')
    request.onsuccess = () => resolve(request.result?.value || '')
    request.onerror = () => reject(request.error || new Error('Last project record could not be read.'))
  })
  return loadAnimationProject(id)
}

export async function listAnimationProjects() {
  const database = await openDatabase()
  return new Promise((resolve, reject) => {
    const request = database.transaction('projects', 'readonly').objectStore('projects').getAll()
    request.onsuccess = () => resolve((request.result || []).map(({ id, name, updatedAt }) => ({ id, name, updatedAt })).sort((a, b) => b.updatedAt - a.updatedAt))
    request.onerror = () => reject(request.error || new Error('Saved animation project list could not be read.'))
  })
}

export async function saveAnimationProjectVersion(project, note = '') {
  const database = await openDatabase()
  const version = {
    id: `${project.id}:${Date.now()}:${crypto.randomUUID()}`,
    projectId: project.id,
    projectName: project.name || 'Untitled Animation',
    createdAt: Date.now(),
    note: String(note || '').trim().slice(0, 240),
    envelope: serializeProject(project),
  }
  await new Promise((resolve, reject) => {
    const transaction = database.transaction('versions', 'readwrite')
    transaction.objectStore('versions').put(version)
    transaction.oncomplete = resolve
    transaction.onerror = () => reject(transaction.error || new Error('Project version could not be saved.'))
    transaction.onabort = () => reject(transaction.error || new Error('Project version save was interrupted.'))
  })
  const versions = await listAnimationProjectVersions(project.id)
  // Audio recordings are embedded in the editable project, so keep a small
  // rolling history to avoid multiplying large data URLs in IndexedDB.
  const stale = versions.slice(10)
  if (stale.length) {
    await new Promise((resolve, reject) => {
      const transaction = database.transaction('versions', 'readwrite')
      const store = transaction.objectStore('versions')
      stale.forEach(item => store.delete(item.id))
      transaction.oncomplete = resolve
      transaction.onerror = () => reject(transaction.error || new Error('Old project versions could not be pruned.'))
    })
  }
  return version
}

export async function listAnimationProjectVersions(projectId) {
  if (!projectId) return []
  const database = await openDatabase()
  const rows = await new Promise((resolve, reject) => {
    const request = database.transaction('versions', 'readonly').objectStore('versions').getAll()
    request.onsuccess = () => resolve(request.result || [])
    request.onerror = () => reject(request.error || new Error('Project versions could not be read.'))
  })
  return rows.filter(item => item.projectId === projectId).sort((a, b) => b.createdAt - a.createdAt)
}

export async function loadAnimationProjectVersion(id) {
  if (!id) return null
  const database = await openDatabase()
  const row = await new Promise((resolve, reject) => {
    const request = database.transaction('versions', 'readonly').objectStore('versions').get(id)
    request.onsuccess = () => resolve(request.result || null)
    request.onerror = () => reject(request.error || new Error('Project version could not be read.'))
  })
  return row?.envelope ? deserializeProject(row.envelope) : null
}
