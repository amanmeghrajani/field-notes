import React, { useState } from 'react'
import {
  KeyboardAvoidingView,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native'
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context'
import { StatusBar } from 'expo-status-bar'
import * as Crypto from 'expo-crypto'
import { openDatabaseSync } from 'expo-sqlite'
import { useNetInfo } from '@react-native-community/netinfo'
import Feather from '@expo/vector-icons/Feather'
import { Journal } from './src/storage'
import { planMerge } from './src/merge'
import { connect, sync, SyncError } from './src/sync'
import { type Local, type Content, type Attachment, split, statusOf, trace } from './src/model'
import { Scenery } from './src/Scenery'

const journal = new Journal(openDatabaseSync('observations.sqlite'), () => Crypto.randomUUID())
const remote = connect(process.env.EXPO_PUBLIC_API_URL ?? 'http://127.0.0.1:4314')
const ink = '#183e37',
  accent = '#ae471c',
  muted = '#526960',
  paper = '#f9f6ec'
type Icon = React.ComponentProps<typeof Feather>['name']
function Button({
  label,
  icon,
  onPress,
  id,
  light = false,
  disabled = false,
}: {
  label: string
  icon: Icon
  onPress: () => void
  id: string
  light?: boolean
  disabled?: boolean
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      testID={id}
      onPress={onPress}
      style={({ pressed }) => [
        s.button,
        light && s.light,
        (disabled || pressed) && { opacity: 0.56 },
      ]}
    >
      <Feather name={icon} size={17} color={light ? ink : '#fff'} />
      <Text style={[s.action, light && { color: ink }]}>{label}</Text>
    </Pressable>
  )
}
function Setting({
  id,
  label,
  checked,
  toggle,
}: {
  id: string
  label: string
  checked: boolean
  toggle: () => void
}) {
  return (
    <Pressable
      testID={id}
      onPress={toggle}
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      accessibilityState={{ checked }}
      style={[s.line, { paddingVertical: 9, justifyContent: 'flex-start' }]}
    >
      <Feather size={21} color={ink} name={checked ? 'check-square' : 'square'} />
      <Text style={s.body}>{label}</Text>
    </Pressable>
  )
}

function Editor({
  note,
  close,
  saved,
}: {
  note: Local | null
  close: () => void
  saved: (interrupt: string | false) => void
}) {
  const [title, setTitle] = useState(note?.title ?? ''),
    [body, setBody] = useState(note?.body ?? '')
  const [attach, include] = useState(false),
    [interrupt, drop] = useState(false),
    [error, report] = useState(''),
    [writing, write] = useState(false)
  const preview = note?.conflict && planMerge(note, note.conflict)
  async function save() {
    if (writing) return
    write(true)
    try {
      const entry: Content = {
        id: note?.id ?? Crypto.randomUUID(),
        title: title.trim(),
        body: body.trim(),
      }
      let attachment: Attachment | undefined
      if (attach) {
        const csv =
          'survey,index,elevation_m,count\n' +
          trace
            .split('\n')
            .map((row) => entry.id + ',' + row)
            .join('\n')
        const hash = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, csv)
        attachment = { hash, parts: split(csv), confirmed: 0 }
      }
      journal.save(entry, attachment)
      saved(attach && interrupt ? entry.id : false)
    } catch {
      report('Could not save this note. Try again.')
      write(false)
    }
  }
  function resolve(choice: 'merge' | 'mine' | 'theirs') {
    if (!note) return
    try {
      journal.resolve(note.id, choice)
      saved(false)
    } catch (e) {
      report((e as Error).message)
    }
  }
  return (
    <Modal visible presentationStyle="pageSheet" animationType="slide" onRequestClose={close}>
      <KeyboardAvoidingView behavior="padding" style={s.screen}>
        <ScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ padding: 24, gap: 15 }}
        >
          <View style={[s.line, { paddingRight: 54 }]}>
            <Text style={s.heading}>
              {note?.conflict ? 'Resolve edits' : note ? 'Edit note' : 'New note'}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close"
              onPress={close}
              hitSlop={12}
            >
              <Feather name="x" size={25} color={ink} />
            </Pressable>
          </View>
          {note?.conflict ? (
            <>
              {[note, note.conflict].map((entry, i) => (
                <View key={i} style={[s.card, s.copy]}>
                  <Text style={s.caption}>
                    {i === 0 ? 'THIS DEVICE' : 'TEAM COPY'} · V{entry.version}
                  </Text>
                  <Text style={s.name}>{entry.title}</Text>
                  <Text style={s.body}>{entry.body}</Text>
                  {entry.file && <Text style={s.meta}>Survey CSV · {entry.file.slice(0, 8)}</Text>}
                </View>
              ))}
              {preview?.ok ? (
                <>
                  <View style={[s.card, s.copy, s.preview]} testID="merge-preview">
                    <View style={s.inline}>
                      <Feather name="git-merge" size={15} color={ink} />
                      <Text style={s.eyebrow}>MERGE PREVIEW</Text>
                    </View>
                    <Text style={s.name}>{preview.title}</Text>
                    <Text style={s.body} testID="merged-text">
                      {preview.body}
                    </Text>
                    {preview.file && (
                      <Text style={s.meta}>Survey CSV · {preview.file.slice(0, 8)}</Text>
                    )}
                    <Text style={s.meta}>{preview.detail}</Text>
                  </View>
                  <Button
                    id="merge"
                    label="Use merged copy"
                    icon="git-merge"
                    onPress={() => resolve('merge')}
                  />
                </>
              ) : (
                <Text role="alert" style={s.warn}>
                  {preview?.reason}
                </Text>
              )}
              <Button
                id="mine"
                label="Keep mine"
                icon="smartphone"
                light
                onPress={() => resolve('mine')}
              />
              <Button
                id="theirs"
                label="Use team copy"
                icon="users"
                light
                onPress={() => resolve('theirs')}
              />
            </>
          ) : (
            <>
              <Text style={s.eyebrow}>SITE NAME</Text>
              <TextInput
                accessibilityLabel="Site name"
                testID="title"
                placeholderTextColor={muted}
                style={s.input}
                maxLength={70}
                value={title}
                onChangeText={setTitle}
                placeholder="Willow Ridge"
                returnKeyType="done"
              />
              <Text style={s.eyebrow}>OBSERVATION</Text>
              <TextInput
                accessibilityLabel="Observation"
                testID="body"
                placeholderTextColor={muted}
                style={[s.input, { height: 102, textAlignVertical: 'top' }]}
                maxLength={2000}
                multiline
                value={body}
                onChangeText={setBody}
                placeholder="What did you notice?"
              />
              {!note?.file && (
                <View>
                  <Setting
                    id="attach"
                    label="Attach sample survey CSV"
                    checked={attach}
                    toggle={() => include(!attach)}
                  />
                  {attach && (
                    <Setting
                      id="interrupt"
                      label="Simulate lost upload reply"
                      checked={interrupt}
                      toggle={() => drop(!interrupt)}
                    />
                  )}
                </View>
              )}
              <Button
                id="save"
                label="Save on device"
                icon="save"
                onPress={save}
                disabled={!body.trim() || !title.trim() || writing}
              />
            </>
          )}
          {error && (
            <Text role="alert" style={s.warn}>
              {error}
            </Text>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  )
}

export default function App() {
  const [notes, setNotes] = useState(() => journal.list()),
    [editing, edit] = useState<Local | null | undefined>(undefined)
  const [flight, simulate] = useState(false),
    [busy, working] = useState(false),
    [message, say] = useState(''),
    [drop, interrupt] = useState<string | false>(false)
  const net = useNetInfo()
  const offline = flight || net.isConnected === false
  const pending = notes.filter((n) => statusOf(n) !== 'Synced')
  const refresh = () => setNotes(journal.list())
  async function send() {
    if (offline || busy) return
    working(true)
    say('Syncing…')
    try {
      const result = await sync(journal, remote, { offline, interrupt: drop, changed: refresh })
      say(result)
    } catch {
      const partial = journal.list().some((n) => statusOf(n) === 'Uploading')
      say(partial ? 'Upload interrupted. Sync to resume.' : 'No reply. Your edits are safe here.')
    } finally {
      interrupt(false)
      working(false)
      refresh()
    }
  }
  async function peer(id: string) {
    working(true)
    try {
      await remote.peer(id)
      say('Teammate edit saved. Sync to compare.')
    } catch (error) {
      say(
        error instanceof SyncError && error.status === 422
          ? 'There is no room for another sample observation.'
          : 'Start the local API and try again.',
      )
    } finally {
      working(false)
    }
  }
  return (
    <SafeAreaProvider>
      <SafeAreaView style={s.screen}>
        <StatusBar style="dark" />
        <ScrollView contentContainerStyle={s.page}>
          <View style={[s.line, { paddingRight: 54 }]}>
            <View style={s.inline}>
              <Feather name="compass" color={accent} size={23} />
              <Text style={s.eyebrow}>RIVER SURVEY</Text>
            </View>
            <Pressable
              accessibilityRole="button"
              testID="network"
              accessibilityLabel={offline ? 'Go online' : 'Work offline'}
              disabled={busy}
              onPress={() => {
                simulate(!flight)
                say('')
              }}
              style={[s.inline, s.badge, { backgroundColor: offline ? '#ffe2bc' : '#e0ede2' }]}
            >
              <Feather
                name={offline ? 'wifi-off' : 'wifi'}
                size={14}
                color={offline ? accent : ink}
              />
              <Text style={[s.label, { color: offline ? accent : ink }]}>
                {offline ? 'Offline' : 'Online'}
              </Text>
            </Pressable>
          </View>
          <View style={s.hero}>
            <Scenery />
            <Text style={s.title}>Field Notes</Text>
            <Text style={s.sub}>
              {notes.length} {notes.length === 1 ? 'entry' : 'entries'} · {pending.length} pending
            </Text>
          </View>
          <View style={s.line}>
            <Button
              id="new"
              icon="plus"
              label="New note"
              onPress={() => edit(null)}
              disabled={busy}
            />
            <Button
              id="sync"
              icon="refresh-cw"
              label={busy ? 'Working…' : 'Sync now'}
              onPress={send}
              light
              disabled={busy || offline}
            />
          </View>
          {Boolean(message || offline) && (
            <View style={s.banner}>
              <Feather name={offline ? 'wifi-off' : 'info'} size={16} color={ink} />
              <Text accessibilityLiveRegion="polite" style={s.feedback}>
                {offline ? 'Offline mode · changes stay on this device.' : message}
              </Text>
            </View>
          )}
          <View style={[s.line, { marginTop: 7 }]}>
            <Text style={s.section}>Observations</Text>
            <Text style={s.caption}>LOCAL JOURNAL</Text>
          </View>
          {notes.map((item) => {
            const status = statusOf(item),
              warn = !!item.retry || status === 'Conflict' || status === 'Uploading'
            const a = item.attachment
            return (
              <View key={item.id} style={s.card}>
                <Pressable
                  testID={'note-' + item.id}
                  accessibilityRole="button"
                  disabled={busy}
                  accessibilityLabel={(item.conflict ? 'Resolve ' : 'Edit ') + item.title}
                  accessibilityValue={{
                    text: a
                      ? status + ', ' + a.confirmed + ' of ' + a.parts.length + ' parts confirmed'
                      : status,
                  }}
                  onPress={() => edit(item)}
                  style={{ gap: 9 }}
                >
                  <View style={s.line}>
                    <View style={[s.inline, { flex: 1 }]}>
                      <Feather name="map-pin" size={18} color={accent} />
                      <Text style={[s.name, { flexShrink: 1 }]}>{item.title}</Text>
                    </View>
                    <Text style={[s.tag, warn && s.warn]}>{status}</Text>
                  </View>
                  <Text style={s.body}>{item.body}</Text>
                  {!a && item.file && <Text style={s.meta}>Survey CSV · team copy</Text>}
                  {a && (
                    <View style={{ gap: 7 }}>
                      <View style={s.line}>
                        <Text style={s.meta}>Survey CSV</Text>
                        <Text style={s.meta}>
                          {a.confirmed} of {a.parts.length} confirmed
                        </Text>
                      </View>
                      <View style={s.inline}>
                        {a.parts.map((_, i) => (
                          <View
                            key={i}
                            style={[
                              s.segment,
                              { backgroundColor: i < a.confirmed ? '#347566' : '#e6e6dc' },
                            ]}
                          />
                        ))}
                      </View>
                    </View>
                  )}
                  <View style={[s.line, { marginTop: 3 }]}>
                    <Text style={s.meta}>
                      {item.version ? 'Revision ' + item.version : 'Device only'}
                    </Text>
                    <View style={s.inline}>
                      <Text style={s.link}>{item.conflict ? 'Resolve edits' : 'Edit'}</Text>
                      <Feather name="arrow-up-right" size={15} color={ink} />
                    </View>
                  </View>
                </Pressable>
                {item.pending && item.version > 0 && !item.conflict && (
                  <Pressable
                    accessibilityRole="button"
                    testID="peer"
                    disabled={offline || busy}
                    onPress={() => peer(item.id)}
                    style={[s.peer, offline && { opacity: 0.4 }]}
                  >
                    <Feather name="users" size={15} color={accent} />
                    <Text style={s.warn}>Simulate teammate edit</Text>
                  </Pressable>
                )}
              </View>
            )
          })}
          <Text style={[s.meta, { textAlign: 'center' }]}>
            Tap {offline ? 'Offline' : 'Online'} to {offline ? 'reconnect' : 'try offline mode'}.
          </Text>
        </ScrollView>
        {editing !== undefined && (
          <Editor
            note={editing}
            close={() => edit(undefined)}
            saved={(lost) => {
              if (lost) interrupt(lost)
              say(editing?.conflict ? 'Resolution saved. Sync to share.' : 'Saved on this device.')
              refresh()
              edit(undefined)
            }}
          />
        )}
      </SafeAreaView>
    </SafeAreaProvider>
  )
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: paper },
  page: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 45, gap: 15 },
  line: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10 },
  inline: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  eyebrow: { fontSize: 12, fontWeight: '700', letterSpacing: 1.5, color: ink },
  badge: { borderRadius: 22, paddingVertical: 9, paddingHorizontal: 13 },
  label: { fontSize: 14, fontWeight: '600' },
  hero: {
    height: 146,
    borderRadius: 21,
    overflow: 'hidden',
    backgroundColor: '#eee3c5',
    paddingHorizontal: 18,
    paddingVertical: 22,
  },
  title: { fontFamily: 'Georgia', fontSize: 35, letterSpacing: -1.3, color: ink },
  sub: { fontSize: 14, color: ink, marginTop: 7, fontWeight: '500' },
  section: { fontFamily: 'Georgia', fontSize: 23, letterSpacing: -0.6, color: ink },
  caption: { fontSize: 10.5, letterSpacing: 1.15, fontWeight: '600', color: muted },
  heading: { fontFamily: 'Georgia', fontSize: 29, letterSpacing: -0.7, color: ink },
  button: {
    flex: 1,
    minHeight: 48,
    backgroundColor: ink,
    borderRadius: 14,
    justifyContent: 'center',
    alignItems: 'center',
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 10,
  },
  light: { backgroundColor: '#e4e9dc', borderWidth: 1, borderColor: '#ced7c7' },
  action: { fontSize: 16, fontWeight: '600', color: 'white' },
  card: {
    backgroundColor: '#fffefa',
    borderWidth: 1,
    borderColor: '#e1dfd2',
    borderRadius: 17,
    padding: 17,
    gap: 11,
  },
  copy: { gap: 6, padding: 14 },
  preview: { backgroundColor: '#e6efe4', borderColor: '#b2cbb2' },
  name: { fontSize: 18, fontWeight: '600', color: ink, letterSpacing: -0.35 },
  input: {
    borderColor: '#c6c9b9',
    backgroundColor: '#fff',
    borderRadius: 12,
    borderWidth: 1,
    padding: 13,
    fontSize: 16,
    color: ink,
    minHeight: 48,
  },
  body: { fontSize: 16, lineHeight: 22, color: '#334b42' },
  tag: {
    fontSize: 12,
    fontWeight: '700',
    color: ink,
    backgroundColor: '#e9eee5',
    overflow: 'hidden',
    borderRadius: 7,
    paddingVertical: 5,
    paddingHorizontal: 8,
  },
  warn: { color: accent, fontWeight: '600' },
  meta: { fontSize: 13, color: muted },
  link: { fontSize: 14, fontWeight: '600', color: ink },
  banner: {
    flexDirection: 'row',
    gap: 8,
    backgroundColor: '#ede6d2',
    alignItems: 'center',
    padding: 12,
    borderRadius: 11,
  },
  feedback: { fontSize: 14, lineHeight: 19, color: ink, flexShrink: 1 },
  segment: { height: 6, flex: 1, borderRadius: 5 },
  peer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingTop: 13,
    borderTopWidth: 1,
    borderTopColor: '#e8e3d4',
  },
})
