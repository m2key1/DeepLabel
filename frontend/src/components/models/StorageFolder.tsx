import type { ClusterStorage } from '../../api'

const HOME = ''

function freeSpace(bytes: number | null): string {
  if (bytes === null) return ''
  const gb = bytes / 1024 ** 3
  return ` - ${gb < 10 ? Math.floor(gb * 10) / 10 : Math.floor(gb).toLocaleString('en')} GB free`
}

/** The folder a run is kept in unless one is picked: the one of the project it is charged to. */
export function storageFor(storage: ClusterStorage, account: string, picked: string | null): string {
  const offered = (name: string) => storage.projects.some((project) => project.name === name)
  if (picked === HOME || (picked !== null && offered(picked))) return picked
  return offered(account) ? account : HOME
}

/** Where on the cluster a run keeps its data, for a deployment with project folders. */
export function StorageFolder({ storage, account, value, onChange, className }: {
  storage: ClusterStorage
  account: string
  value: string
  onChange: (project: string) => void
  className: string
}) {
  const recommended = storage.projects.filter((project) => project.name === account)
  const others = storage.projects.filter((project) => project.name !== account)
  return (
    <div>
      <label htmlFor="training-storage" className="mb-1 block text-xs font-medium text-ink">
        Store the run in
      </label>
      <select id="training-storage" data-testid="train-storage" value={value}
              onChange={(e) => onChange(e.target.value)} className={className}>
        {recommended.map((project) => (
          <option key={project.name} value={project.name}>
            Project {project.name}{freeSpace(project.free)} (recommended)
          </option>
        ))}
        <option value={HOME}>Home folder{freeSpace(storage.home_free)}</option>
        {others.map((project) => (
          <option key={project.name} value={project.name}>Project {project.name}{freeSpace(project.free)}</option>
        ))}
      </select>
      <p className="mt-1 text-xs text-ink-muted">
        Training pictures and checkpoints need space there while the run lasts. Only you can open them,
        and they are deleted once the model is fetched.
      </p>
    </div>
  )
}
