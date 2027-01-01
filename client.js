window.__ModuleLoader__.load({
  id: '@local/dsh-video-read',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useRef, useState, useSyncExternalStore } = React
    const NS = 'dsh-video-read'

    const EN = {
      title: 'Video input',
      hint: 'Enable video for these models. Codex adds the Codex-style video_read tool.',
      video: 'Video',
      codex: 'Codex',
      loading: 'Loading models…',
      noModels: 'No routable models for this provider.',
      saveFailed: 'Could not save video settings.',
      unavailable: 'Video settings are not available.',
      readOnly: 'Model settings are read-only.',
      catalogError: 'Could not load models.',
    }
    const ZH = {
      title: '视频输入',
      hint: '为这些模型启用视频；勾选 Codex 后会额外提供 Codex 风格的 video_read 工具。',
      video: '视频',
      codex: 'Codex',
      loading: '正在加载模型…',
      noModels: '这个 Provider 暂无可路由模型。',
      saveFailed: '视频设置保存失败。',
      unavailable: '视频设置暂不可用。',
      readOnly: '模型设置当前为只读。',
      catalogError: '模型列表加载失败。',
    }
    const DICTS = { en: EN, zh: ZH, ja: EN, es: EN, fr: EN, de: EN, ru: EN, pt: EN }

    const STYLE = {
      fieldset: {
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: 8,
        padding: '9px 12px 10px',
        margin: '8px 0 10px',
        color: 'var(--dsw-alias-label-primary)',
      },
      legend: {
        padding: '0 4px',
        fontSize: 12,
        color: 'var(--dsw-alias-label-secondary)',
      },
      hint: {
        margin: '0 0 8px',
        fontSize: 12,
        lineHeight: 1.5,
        color: 'var(--dsw-alias-label-secondary)',
      },
      list: {
        listStyle: 'none',
        margin: 0,
        padding: 0,
        display: 'grid',
        gap: 5,
      },
      row: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
        minHeight: 22,
      },
      model: {
        minWidth: 0,
        overflowWrap: 'anywhere',
        fontSize: 12,
      },
      controls: {
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'flex-end',
        flexWrap: 'wrap',
        gap: 10,
        flexShrink: 0,
      },
      label: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        fontSize: 12,
        cursor: 'pointer',
      },
      checkbox: {
        margin: 0,
        accentColor: 'var(--dsw-alias-brand-primary)',
      },
      error: {
        margin: '7px 0 0',
        fontSize: 12,
        color: 'var(--dsw-alias-state-error-primary)',
      },
    }

    function createCatalogStore(remote) {
      let snapshot = { status: 'idle', groups: [], failures: [], error: null }
      let pending = null
      const listeners = new Set()
      const publish = next => {
        snapshot = next
        for (const listener of [...listeners]) listener()
      }
      const load = (force = false) => {
        if (pending !== null) return pending
        if (snapshot.status === 'ready' && !force) return Promise.resolve()
        publish({ ...snapshot, status: 'loading', error: null })
        pending = Promise.resolve().then(() => remote.models.catalog()).then(
          result => {
            if (result?.ok) {
              publish({
                status: 'ready',
                groups: Array.isArray(result.value?.groups) ? result.value.groups : [],
                failures: Array.isArray(result.value?.failures) ? result.value.failures : [],
                error: null,
              })
            } else {
              publish({
                status: 'error',
                groups: [],
                failures: [],
                error: result?.error?.message ?? 'model catalog failed',
              })
            }
          },
          error => publish({
            status: 'error',
            groups: [],
            failures: [],
            error: error instanceof Error ? error.message : String(error),
          }),
        ).finally(() => { pending = null })
        return pending
      }
      return {
        load,
        subscribe(listener) {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        getSnapshot() { return snapshot },
      }
    }

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, DICTS), 'dsh-video-read: register client locale')
      const t = ctx.locale.bind(NS)
      const catalog = createCatalogStore(ctx.remote)
      void catalog.load()
      if (typeof ctx.remote.$on === 'function') {
        ctx.effect(() => ctx.remote.$on('llm/adapters-updated', () => { void catalog.load(true) }),
          'dsh-video-read: refresh model catalog')
        ctx.effect(() => ctx.remote.$on('settings/document-updated', () => { void catalog.load(true) }),
          'dsh-video-read: refresh model catalog after settings edits')
      }

      const form = ctx.configForms.get('dsh-video-read')
      const subscribeForm = listener => form.subscribe(listener)
      const getFormSnapshot = () => form.getSnapshot()
      const configuredModels = provider => {
        try {
          const view = ctx.configForms.describe().getSnapshot().view
          const namespace = view?.namespaces?.find?.(candidate => candidate.ns === provider?.settingsNs)
          let value = namespace?.value
          for (const key of provider?.settingsPath ?? []) value = value?.[key]
          const models = value?.models
          if (!Array.isArray(models)) return []
          return models
            .filter(model => typeof model?.id === 'string' && model.id !== '')
            .map(model => ({
              id: model.id,
              name: typeof model.name === 'string' && model.name !== '' ? model.name : model.id,
            }))
        } catch {
          return []
        }
      }

      function VideoAccessPanel(props) {
        const providerId = props?.provider?.provider
        const catalogState = useSyncExternalStore(catalog.subscribe, catalog.getSnapshot)
        const formState = useSyncExternalStore(subscribeForm, getFormSnapshot)
        const [pending, setPending] = useState(false)
        const [error, setError] = useState(null)
        const reloadedMissing = useRef(false)
        const group = typeof providerId === 'string'
          ? catalogState.groups.find(candidate => candidate.id === providerId)
          : undefined
        const fallbackModels = typeof providerId === 'string' ? configuredModels(props?.provider) : []
        const models = group !== undefined && Array.isArray(group.models) && group.models.length > 0
          ? group.models
          : fallbackModels

        useEffect(() => {
          if (typeof providerId !== 'string' || providerId === '') return
          if (catalogState.status === 'idle') {
            void catalog.load()
            return
          }
          if (catalogState.status === 'error' && !reloadedMissing.current) {
            reloadedMissing.current = true
            void catalog.load(true)
            return
          }
          if (catalogState.status === 'ready'
            && (group === undefined || !Array.isArray(group.models) || group.models.length === 0)
            && !reloadedMissing.current) {
            reloadedMissing.current = true
            void catalog.load(true)
          }
        }, [providerId, catalogState.status, group])

        if (typeof providerId !== 'string' || providerId === '') return null
        if (formState.status !== 'ready') {
          if (formState.status === 'unavailable') {
            return h('p', { style: { ...STYLE.hint, margin: '6px 0' } }, t('unavailable'))
          }
          return null
        }
        if (models.length === 0) {
          if (catalogState.status === 'error') {
            return h('p', { role: 'alert', style: STYLE.error }, t('catalogError'))
          }
          return null
        }

        const config = formState.value ?? {}
        const videoModels = Array.isArray(config.videoModels) ? config.videoModels : []
        const codexModels = Array.isArray(config.codexModels) ? config.codexModels : []
        const readOnly = formState.writable !== true
        const keyOf = model => `${providerId}/${model.id}`
        const save = async (nextVideoModels, nextCodexModels) => {
          if (readOnly || pending) return
          setPending(true)
          setError(null)
          try {
            const accepted = await form.mutate([
              { op: 'set', path: ['videoModels'], value: nextVideoModels },
              { op: 'set', path: ['codexModels'], value: nextCodexModels },
            ])
            if (!accepted) setError(t('saveFailed'))
          } catch (failure) {
            setError(failure instanceof Error ? failure.message : String(failure))
          } finally {
            setPending(false)
          }
        }
        const toggleVideo = (model, checked) => {
          const key = keyOf(model)
          const nextVideoModels = checked
            ? (videoModels.includes(key) ? videoModels : [...videoModels, key])
            : videoModels.filter(item => item !== key)
          const nextCodexModels = checked ? codexModels : codexModels.filter(item => item !== key)
          void save(nextVideoModels, nextCodexModels)
        }
        const toggleCodex = (model, checked) => {
          const key = keyOf(model)
          if (!videoModels.includes(key)) return
          const nextCodexModels = checked
            ? (codexModels.includes(key) ? codexModels : [...codexModels, key])
            : codexModels.filter(item => item !== key)
          void save(videoModels, nextCodexModels)
        }

        return h('fieldset', { style: STYLE.fieldset, 'aria-label': t('title') }, [
          h('legend', { key: 'legend', style: STYLE.legend }, t('title')),
          h('p', { key: 'hint', style: STYLE.hint }, t('hint')),
          h('ul', { key: 'list', style: STYLE.list }, models.map(model => {
            const key = keyOf(model)
            const videoChecked = videoModels.includes(key)
            return h('li', { key, style: STYLE.row }, [
              h('span', { key: 'name', style: STYLE.model, title: model.id }, model.name ?? model.id),
              h('span', { key: 'controls', style: STYLE.controls }, [
                h('label', { key: 'video', style: STYLE.label, title: t('video') }, [
                  h('input', {
                    key: 'input',
                    type: 'checkbox',
                    style: STYLE.checkbox,
                    checked: videoChecked,
                    disabled: readOnly || pending,
                    'aria-label': `${t('video')} ${model.name ?? model.id}`,
                    onChange: event => toggleVideo(model, event.target.checked),
                  }),
                  h('span', { key: 'text' }, t('video')),
                ]),
                videoChecked
                  ? h('label', { key: 'codex', style: STYLE.label, title: t('hint') }, [
                    h('input', {
                      key: 'input',
                      type: 'checkbox',
                      style: STYLE.checkbox,
                      checked: codexModels.includes(key),
                      disabled: readOnly || pending,
                      'aria-label': `${t('codex')} ${model.name ?? model.id}`,
                      onChange: event => toggleCodex(model, event.target.checked),
                    }),
                    h('span', { key: 'text' }, t('codex')),
                  ])
                  : null,
              ]),
            ])
          })),
          readOnly ? h('p', { key: 'readonly', style: STYLE.hint }, t('readOnly')) : null,
          error === null ? null : h('p', { key: 'error', role: 'alert', style: STYLE.error }, error),
        ])
      }

      const registeredKeys = new Set()
      const registerKey = key => {
        if (typeof key !== 'string' || key === '' || registeredKeys.has(key)) return
        registeredKeys.add(key)
        ctx.slots.inject('settings.models.provider-card', () => ctx.slots.register({
          name: 'settings.models.provider-card',
          key,
        }, VideoAccessPanel))
      }
      // pi-ai cards are the common case and this key is safe to register before
      // the directory fetch settles; other adapter namespaces are added below.
      registerKey('llm-pi-ai')
      void Promise.resolve().then(() => ctx.remote.llm.listConfigurableProviders()).then(result => {
        if (!result?.ok || !Array.isArray(result.value)) return
        for (const provider of result.value) registerKey(provider?.settingsNs)
      }).catch(() => {})
    }

    return {
      inject: ['slots', 'locale', 'remote', 'remote.llm', 'remote.models', 'configForms'],
      apply,
    }
  },
})
