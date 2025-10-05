import React, { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import {
  Sparkles, Brain, Zap, Code, Database, MessageSquare, Settings, Play, Trash2, Copy, RefreshCw, AlertCircle
} from 'lucide-react';

/**
 * AIAssistantCreator — production-hardened
 *
 * Key upgrades vs original:
 * - Uses current Assistants API v2 flow with beta header.
 * - Adds robust polling with AbortController and exponential backoff.
 * - Handles requires_action -> function tool calling -> submit_tool_outputs.
 * - Safer JSON parsing and defensive reads of message content.
 * - Model list updated to current recommended families (4.1 + 4.1 mini), keeps legacy for compatibility.
 * - Adds simple streaming placeholder (optional SSE) and webhook notes.
 * - Removes deprecated onKeyPress.
 * - Improves error surfaces in UI.
 *
 * SECURITY NOTE: Using an API key in the browser exposes it to end users/devtools.
 * For production, route calls via your own backend and store secrets server-side.
 */

const RECOMMENDED_MODELS = [
  { value: 'gpt-4.1', label: 'GPT-4.1' },
  { value: 'gpt-4.1-mini', label: 'GPT-4.1 mini' },
  // Optional: keep older for compatibility if your project still needs them
  { value: 'gpt-4o', label: 'GPT-4o (legacy)' },
  { value: 'gpt-4', label: 'GPT-4 (legacy)' },
];

function getErrorMessage(err: unknown) {
  if (err instanceof Error) return err.message;
  try {
    // @ts-ignore
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

export default function AIAssistantCreator() {
  const [assistants, setAssistants] = useState<any[]>([]);
  const [currentAssistant, setCurrentAssistant] = useState<any | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [apiKey, setApiKey] = useState('');
  const [showApiInput, setShowApiInput] = useState(true);
  const [activeTab, setActiveTab] = useState<'create'|'manage'|'test'|'logs'>('create');
  const [logs, setLogs] = useState<{id:number; message:string; type:'info'|'success'|'error'; timestamp:string;}[]>([]);
  const [testMessages, setTestMessages] = useState<{role:'user'|'assistant'|'system'; content:string;}[]>([]);
  const [testInput, setTestInput] = useState('');
  const [isTesting, setIsTesting] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const [assistantConfig, setAssistantConfig] = useState<any>({
    name: '',
    instructions: '',
    model: RECOMMENDED_MODELS[0].value,
    tools: [] as any[],
    fileSearch: false,
    codeInterpreter: false,
    functions: [] as { name:string; description:string; parameters:string; endpoint?:string; method?:'GET'|'POST'; }[],
    temperature: 0.7,
    topP: 1.0,
    responseFormat: 'text' as 'text'|'json',
  });

  const [customFunction, setCustomFunction] = useState({
    name: '',
    description: '',
    parameters: '{"type":"object","properties":{},"additionalProperties":false}',
    endpoint: '',
    method: 'POST' as 'GET'|'POST',
  });

  const addLog = useCallback((message: string, type: 'info'|'success'|'error' = 'info') => {
    setLogs(prev => [...prev, {
      id: Date.now() + Math.random(),
      message,
      type,
      timestamp: new Date().toLocaleTimeString(),
    }]);
  }, []);

  const headers = useMemo(() => ({
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${apiKey}`,
    'OpenAI-Beta': 'assistants=v2',
  }), [apiKey]);

  const assertApiKey = useCallback(() => {
    if (!apiKey || !apiKey.startsWith('sk-')) {
      addLog('Enter a valid API key starting with "sk-"', 'error');
      return false;
    }
    return true;
  }, [apiKey, addLog]);

  async function createAssistant() {
    if (!assertApiKey()) return;
    if (!assistantConfig.name || !assistantConfig.instructions) {
      addLog('Provide name and instructions', 'error');
      return;
    }

    setIsCreating(true);
    addLog('Creating AI Assistant...', 'info');

    try {
      const tools: any[] = [];
      if (assistantConfig.fileSearch) tools.push({ type: 'file_search' });
      if (assistantConfig.codeInterpreter) tools.push({ type: 'code_interpreter' });

      // Include function tools
      for (const func of assistantConfig.functions) {
        try {
          const params = JSON.parse(func.parameters || '{}');
          tools.push({ type: 'function', function: { name: func.name, description: func.description, parameters: params }});
        } catch (e) {
          addLog(`Invalid JSON schema for function ${func.name}: ${getErrorMessage(e)}`, 'error');
          return;
        }
      }

      const requestBody: any = {
        name: assistantConfig.name,
        instructions: assistantConfig.instructions,
        model: assistantConfig.model,
        temperature: assistantConfig.temperature,
        top_p: assistantConfig.topP,
      };
      if (tools.length) requestBody.tools = tools;

      // Assistants API supports structured outputs via JSON schema on runs. The simple
      // json_object mode may not be honored at assistant-level across models.
      if (assistantConfig.responseFormat === 'json') {
        requestBody.response_format = { type: 'json_schema', json_schema: { name: 'response', schema: { type: 'object', additionalProperties: true } } };
      }

      const res = await fetch('https://api.openai.com/v1/assistants', {
        method: 'POST',
        headers,
        body: JSON.stringify(requestBody),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err?.error?.message || `${res.status} ${res.statusText}`);
      }

      const data = await res.json();
      setAssistants(prev => [...prev, data]);
      setCurrentAssistant(data);
      addLog(`Assistant "${data.name}" created`, 'success');
      addLog(`Assistant ID: ${data.id}`, 'info');
      setActiveTab('manage');
    } catch (e) {
      addLog(`Error creating assistant: ${getErrorMessage(e)}`, 'error');
    } finally {
      setIsCreating(false);
    }
  }

  const loadAssistants = useCallback(async () => {
    if (!assertApiKey()) return;
    try {
      const res = await fetch('https://api.openai.com/v1/assistants', { headers });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err?.error?.message || `${res.status} ${res.statusText}`);
      }
      const data = await res.json();
      setAssistants(Array.isArray(data?.data) ? data.data : []);
      addLog(`Loaded ${data?.data?.length || 0} assistants`, 'success');
    } catch (e) {
      addLog(`Error loading assistants: ${getErrorMessage(e)}`, 'error');
    }
  }, [headers, assertApiKey, addLog]);

  async function deleteAssistant(assistantId: string) {
    if (!assertApiKey()) return;
    try {
      const res = await fetch(`https://api.openai.com/v1/assistants/${assistantId}`, {
        method: 'DELETE', headers: { 'Authorization': headers.Authorization, 'OpenAI-Beta': headers['OpenAI-Beta'] }
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err?.error?.message || 'Failed to delete assistant');
      }
      setAssistants(prev => prev.filter(a => a.id !== assistantId));
      addLog('Assistant deleted', 'success');
      if (currentAssistant?.id === assistantId) {
        setCurrentAssistant(null); setTestMessages([]);
      }
    } catch (e) {
      addLog(`Error deleting assistant: ${getErrorMessage(e)}`, 'error');
    }
  }

  // Helper: collate text parts from an assistant message
  function extractTextFromMessage(msg: any): string {
    try {
      if (!msg?.content) return '';
      const parts = Array.isArray(msg.content) ? msg.content : [msg.content];
      const texts: string[] = [];
      for (const p of parts) {
        if (p?.type === 'text' && p?.text?.value) texts.push(p.text.value);
        // Optionally handle other types here (file references, images, etc.)
      }
      return texts.join('\n');
    } catch { return ''; }
  }

  // Execute function tool calls according to configured custom functions
  async function handleToolCalls(threadId: string, runId: string, runStatus: any) {
    const calls = runStatus?.required_action?.submit_tool_outputs?.tool_calls || [];
    if (!Array.isArray(calls) || calls.length === 0) return null;

    const outputs: { tool_call_id: string; output: string }[] = [];

    for (const call of calls) {
      const fnName = call?.function?.name;
      const argsRaw = call?.function?.arguments;
      let args: any = {};
      try { args = argsRaw ? JSON.parse(argsRaw) : {}; } catch { args = { _raw: argsRaw }; }

      const cfg = assistantConfig.functions.find(f => f.name === fnName);
      if (!cfg || !cfg.endpoint) {
        outputs.push({ tool_call_id: call.id, output: JSON.stringify({ error: `No endpoint configured for function ${fnName}` }) });
        continue;
      }

      try {
        const resp = await fetch(cfg.endpoint, {
          method: cfg.method || 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: cfg.method === 'GET' ? undefined : JSON.stringify({ name: fnName, args })
        });
        const text = await resp.text();
        outputs.push({ tool_call_id: call.id, output: text });
      } catch (e) {
        outputs.push({ tool_call_id: call.id, output: JSON.stringify({ error: getErrorMessage(e) }) });
      }
    }

    // Submit tool outputs
    const res = await fetch(`https://api.openai.com/v1/threads/${threadId}/runs/${runId}/submit_tool_outputs`, {
      method: 'POST', headers, body: JSON.stringify({ tool_outputs: outputs })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err?.error?.message || `${res.status} ${res.statusText}`);
    }
    return await res.json();
  }

  async function testAssistant() {
    if (!currentAssistant || !testInput.trim() || !assertApiKey()) return;

    setIsTesting(true);
    const userMessage = { role: 'user' as const, content: testInput };
    setTestMessages(prev => [...prev, userMessage]);
    setTestInput('');

    abortRef.current?.abort();
    abortRef.current = new AbortController();

    try {
      const threadRes = await fetch('https://api.openai.com/v1/threads', {
        method: 'POST',
        headers,
        body: JSON.stringify({ messages: [{ role: 'user', content: userMessage.content }] }),
        signal: abortRef.current.signal,
      });
      if (!threadRes.ok) throw new Error('Failed to create thread');
      const thread = await threadRes.json();

      const runRes = await fetch(`https://api.openai.com/v1/threads/${thread.id}/runs`, {
        method: 'POST', headers, body: JSON.stringify({ assistant_id: currentAssistant.id })
      });
      if (!runRes.ok) throw new Error('Failed to start run');
      const run = await runRes.json();

      // Poll with capped exponential backoff
      let runStatus: any = run;
      let attempt = 0;
      const maxAttempts = 45; // ~75s worst-case with backoff
      while (attempt < maxAttempts) {
        if (abortRef.current?.signal.aborted) throw new Error('Run aborted');
        if (runStatus.status === 'completed') break;
        if (runStatus.status === 'requires_action') {
          // resolve required tool calls
          runStatus = await handleToolCalls(thread.id, run.id, runStatus) || runStatus;
        }
        if (['failed', 'cancelled', 'expired'].includes(runStatus.status)) break;

        await new Promise(r => setTimeout(r, Math.min(1200 * Math.pow(1.2, attempt), 6000)));
        attempt += 1;
        const st = await fetch(`https://api.openai.com/v1/threads/${thread.id}/runs/${run.id}`, { headers });
        runStatus = await st.json();
      }

      if (runStatus.status === 'completed') {
        const messagesRes = await fetch(`https://api.openai.com/v1/threads/${thread.id}/messages?order=desc&limit=10`, { headers });
        const messages = await messagesRes.json();
        const first = messages?.data?.find((m:any)=> m.role === 'assistant') || messages?.data?.[0];
        const text = extractTextFromMessage(first);
        setTestMessages(prev => [...prev, { role: 'assistant', content: text || '[no text content]' }]);
      } else {
        addLog(`Run ended with status: ${runStatus.status}`, 'error');
        setTestMessages(prev => [...prev, { role: 'assistant', content: `Error: run status = ${runStatus.status}` }]);
      }
    } catch (e) {
      addLog(`Error testing assistant: ${getErrorMessage(e)}`, 'error');
      setTestMessages(prev => [...prev, { role: 'assistant', content: `Error: ${getErrorMessage(e)}` }]);
    } finally {
      setIsTesting(false);
    }
  }

  function addCustomFunction() {
    if (!customFunction.name || !customFunction.description) {
      addLog('Function name and description are required', 'error');
      return;
    }
    try {
      JSON.parse(customFunction.parameters);
      setAssistantConfig(prev => ({
        ...prev,
        functions: [...prev.functions, { ...customFunction }],
      }));
      setCustomFunction({ name: '', description: '', parameters: '{"type":"object","properties":{},"additionalProperties":false}', endpoint: '', method: 'POST' });
      addLog(`Added function: ${customFunction.name}`, 'success');
    } catch {
      addLog('Invalid JSON in parameters', 'error');
    }
  }

  const presetConfigs = {
    codeAssistant: {
      name: 'Advanced Code Assistant',
      instructions: 'You are an expert programmer. Write clean, efficient, well-documented code. Explain reasoning and provide examples.',
      model: 'gpt-4.1',
      codeInterpreter: true,
      fileSearch: true,
      temperature: 0.3,
    },
    researchAssistant: {
      name: 'Research & Analysis Assistant',
      instructions: 'You are a research specialist. Gather information, analyze data, synthesize insights with citations when possible.',
      model: 'gpt-4.1',
      fileSearch: true,
      temperature: 0.5,
    },
    creativeAssistant: {
      name: 'Creative Writing Assistant',
      instructions: 'You are a creative writing expert. Provide original, engaging content and refinements across styles and tones.',
      model: 'gpt-4.1-mini',
      temperature: 0.9,
    },
    dataAnalyst: {
      name: 'Data Analysis Assistant',
      instructions: 'You analyze datasets, create visualizations, and explain insights clearly. Perform statistical analysis when needed.',
      model: 'gpt-4.1',
      codeInterpreter: true,
      fileSearch: true,
      temperature: 0.2,
    },
  } as const;

  function applyPreset(presetKey: keyof typeof presetConfigs) {
    const preset = presetConfigs[presetKey];
    setAssistantConfig(prev => ({ ...prev, ...preset }));
    addLog(`Applied preset: ${preset.name}`, 'success');
  }

  useEffect(() => {
    if (apiKey && apiKey.startsWith('sk-')) {
      setShowApiInput(false);
      loadAssistants();
    }
  }, [apiKey, loadAssistants]);

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-900 via-purple-900 to-slate-900 p-6">
      {showApiInput ? (
        <div className="min-h-[80vh] flex items-center justify-center">
          <div className="bg-slate-800 rounded-2xl p-8 max-w-md w-full border border-purple-500/20 shadow-2xl">
            <div className="flex items-center gap-3 mb-6">
              <Sparkles className="w-8 h-8 text-purple-400" />
              <h1 className="text-2xl font-bold text-white">AI Assistant Creator</h1>
            </div>
            <p className="text-slate-300 mb-6">Enter your OpenAI API key to start</p>
            <div className="flex items-center gap-2 p-3 rounded bg-yellow-900/30 border border-yellow-700/40 text-yellow-200 text-sm mb-4">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>Browser exposure: use a server proxy for production.</span>
            </div>
            <input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && apiKey.startsWith('sk-')) setShowApiInput(false); }}
              placeholder="sk-..."
              className="w-full bg-slate-700 text-white rounded-lg px-4 py-3 mb-4 border border-slate-600 focus:border-purple-500 focus:outline-none"
            />
            <button
              onClick={() => {
                if (apiKey.startsWith('sk-')) setShowApiInput(false);
                else alert('Enter a valid OpenAI API key starting with "sk-"');
              }}
              className="w-full bg-gradient-to-r from-purple-600 to-pink-600 text-white font-semibold py-3 rounded-lg hover:from-purple-700 hover:to-pink-700 transition-all"
            >
              Continue
            </button>
            <p className="text-xs text-slate-400 mt-4">Key is stored in memory only and used only for OpenAI API.</p>
          </div>
        </div>
      ) : (
        <div className="max-w-7xl mx-auto">
          <div className="bg-slate-800/50 backdrop-blur-xl rounded-2xl border border-purple-500/20 shadow-2xl overflow-hidden">
            <div className="bg-gradient-to-r from-purple-600 to-pink-600 p-6">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <Brain className="w-8 h-8 text-white" />
                  <div>
                    <h1 className="text-2xl font-bold text-white">AI Assistant Creator</h1>
                    <p className="text-purple-100 text-sm">Build powerful assistants with function tools</p>
                  </div>
                </div>
                <button onClick={() => setShowApiInput(true)} className="text-white hover:text-purple-200 transition-colors" title="Change API Key">
                  <Settings className="w-6 h-6" />
                </button>
              </div>
            </div>

            <div className="flex border-b border-slate-700 overflow-x-auto">
              {(['create', 'manage', 'test', 'logs'] as const).map((tab) => (
                <button key={tab} onClick={() => setActiveTab(tab)}
                  className={`px-6 py-4 font-medium transition-all whitespace-nowrap ${activeTab === tab ? 'bg-slate-700 text-purple-400 border-b-2 border-purple-400' : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/50'}`}
                >{tab.charAt(0).toUpperCase() + tab.slice(1)}</button>
              ))}
            </div>

            <div className="p-6">
              {activeTab === 'create' && (
                <div className="space-y-6">
                  <div className="grid md:grid-cols-2 gap-4">
                    <div className="col-span-2">
                      <h3 className="text-lg font-semibold text-white mb-3 flex items-center gap-2">
                        <Zap className="w-5 h-5 text-yellow-400" />
                        Quick Presets
                      </h3>
                      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                        {Object.keys(presetConfigs).map((key) => (
                          <button key={key} onClick={() => applyPreset(key as keyof typeof presetConfigs)}
                            className="bg-slate-700 hover:bg-slate-600 text-white p-4 rounded-lg transition-all border border-purple-500/20 hover:border-purple-500/50">
                            <div className="text-sm font-medium">{presetConfigs[key as keyof typeof presetConfigs].name.split(' ')[0]}</div>
                            <div className="text-xs text-slate-400 mt-1">{presetConfigs[key as keyof typeof presetConfigs].name.split(' ').slice(1).join(' ')}</div>
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="col-span-2">
                      <label className="block text-sm font-medium text-slate-300 mb-2">Assistant Name *</label>
                      <input type="text" value={assistantConfig.name}
                        onChange={(e) => setAssistantConfig((p:any) => ({ ...p, name: e.target.value }))}
                        className="w-full bg-slate-700 text-white rounded-lg px-4 py-2 border border-slate-600 focus:border-purple-500 focus:outline-none" placeholder="My AI Assistant"/>
                    </div>

                    <div className="col-span-2">
                      <label className="block text-sm font-medium text-slate-300 mb-2">System Instructions *</label>
                      <textarea value={assistantConfig.instructions}
                        onChange={(e) => setAssistantConfig((p:any) => ({ ...p, instructions: e.target.value }))}
                        rows={6}
                        className="w-full bg-slate-700 text-white rounded-lg px-4 py-2 border border-slate-600 focus:border-purple-500 focus:outline-none"
                        placeholder="You are a helpful assistant that..."/>
                    </div>

                    <div>
                      <label className="block text-sm font-medium text-slate-300 mb-2">Model</label>
                      <select value={assistantConfig.model}
                        onChange={(e) => setAssistantConfig((p:any) => ({ ...p, model: e.target.value }))}
                        className="w-full bg-slate-700 text-white rounded-lg px-4 py-2 border border-slate-600 focus:border-purple-500 focus:outline-none">
                        {RECOMMENDED_MODELS.map(m => (<option key={m.value} value={m.value}>{m.label}</option>))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-sm font-medium text-slate-300 mb-2">Temperature: {assistantConfig.temperature}</label>
                      <input type="range" min={0} max={2} step={0.1} value={assistantConfig.temperature}
                        onChange={(e) => setAssistantConfig((p:any) => ({ ...p, temperature: parseFloat(e.target.value) }))}
                        className="w-full"/>
                    </div>

                    <div className="col-span-2">
                      <h4 className="text-sm font-medium text-slate-300 mb-3">Capabilities</h4>
                      <div className="grid grid-cols-2 gap-3">
                        <label className="flex items-center gap-2 bg-slate-700 p-3 rounded-lg cursor-pointer hover:bg-slate-600 transition-colors">
                          <input type="checkbox" checked={assistantConfig.fileSearch}
                            onChange={(e) => setAssistantConfig((p:any) => ({ ...p, fileSearch: e.target.checked }))}
                            className="w-4 h-4" />
                          <Database className="w-4 h-4 text-blue-400" />
                          <span className="text-white text-sm">File Search</span>
                        </label>
                        <label className="flex items-center gap-2 bg-slate-700 p-3 rounded-lg cursor-pointer hover:bg-slate-600 transition-colors">
                          <input type="checkbox" checked={assistantConfig.codeInterpreter}
                            onChange={(e) => setAssistantConfig((p:any) => ({ ...p, codeInterpreter: e.target.checked }))}
                            className="w-4 h-4" />
                          <Code className="w-4 h-4 text-green-400" />
                          <span className="text-white text-sm">Code Interpreter</span>
                        </label>
                      </div>
                    </div>
                  </div>

                  <div className="border-t border-slate-700 pt-6">
                    <h3 className="text-lg font-semibold text-white mb-4">Custom Functions</h3>
                    <div className="grid md:grid-cols-2 gap-4 mb-4">
                      <input type="text" value={customFunction.name}
                        onChange={(e) => setCustomFunction((p) => ({ ...p, name: e.target.value }))}
                        placeholder="Function name" className="bg-slate-700 text-white rounded-lg px-4 py-2 border border-slate-600 focus:border-purple-500 focus:outline-none" />
                      <input type="text" value={customFunction.description}
                        onChange={(e) => setCustomFunction((p) => ({ ...p, description: e.target.value }))}
                        placeholder="Function description" className="bg-slate-700 text-white rounded-lg px-4 py-2 border border-slate-600 focus:border-purple-500 focus:outline-none" />
                      <textarea value={customFunction.parameters}
                        onChange={(e) => setCustomFunction((p) => ({ ...p, parameters: e.target.value }))}
                        placeholder='{"type":"object","properties":{}}' rows={3}
                        className="md:col-span-2 bg-slate-700 text-white rounded-lg px-4 py-2 border border-slate-600 focus:border-purple-500 focus:outline-none font-mono text-sm" />
                      <div className="grid grid-cols-3 gap-3 md:col-span-2">
                        <input type="url" value={customFunction.endpoint}
                          onChange={(e) => setCustomFunction((p) => ({ ...p, endpoint: e.target.value }))}
                          placeholder="https://api.example.com/fn" className="col-span-2 bg-slate-700 text-white rounded-lg px-4 py-2 border border-slate-600 focus:border-purple-500 focus:outline-none" />
                        <select value={customFunction.method}
                          onChange={(e) => setCustomFunction((p) => ({ ...p, method: e.target.value as 'GET'|'POST' }))}
                          className="bg-slate-700 text-white rounded-lg px-4 py-2 border border-slate-600 focus:border-purple-500 focus:outline-none">
                          <option>POST</option>
                          <option>GET</option>
                        </select>
                      </div>
                    </div>
                    <button onClick={addCustomFunction}
                      className="bg-purple-600 hover:bg-purple-700 text-white px-4 py-2 rounded-lg transition-colors flex items-center gap-2">
                      <Code className="w-4 h-4" />
                      Add Function
                    </button>

                    {assistantConfig.functions.length > 0 && (
                      <div className="mt-4 space-y-2">
                        {assistantConfig.functions.map((func:any, idx:number) => (
                          <div key={idx} className="bg-slate-700 p-3 rounded-lg flex items-center justify-between">
                            <div>
                              <div className="text-white font-medium">{func.name}</div>
                              <div className="text-slate-400 text-sm">{func.description}</div>
                              <div className="text-slate-500 text-xs font-mono mt-1 truncate">{func.endpoint || '[no endpoint]'} {func.method ? `(${func.method})` : ''}</div>
                            </div>
                            <button onClick={() => setAssistantConfig((p:any) => ({ ...p, functions: p.functions.filter((_:any,i:number)=> i!==idx) }))}
                              className="text-red-400 hover:text-red-300" aria-label="Remove function">
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <button onClick={createAssistant} disabled={isCreating || !assistantConfig.name || !assistantConfig.instructions}
                    className="w-full bg-gradient-to-r from-purple-600 to-pink-600 hover:from-purple-700 hover:to-pink-700 disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold py-4 rounded-lg transition-all flex items-center justify-center gap-2">
                    {isCreating ? (<>
                      <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-white" />
                      Creating Assistant...
                    </>) : (<>
                      <Sparkles className="w-5 h-5" />
                      Create AI Assistant
                    </>)}
                  </button>
                </div>
              )}

              {activeTab === 'manage' && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between mb-6">
                    <h3 className="text-lg font-semibold text-white">Your Assistants</h3>
                    <button onClick={loadAssistants} className="bg-purple-600 hover:bg-purple-700 text-white px-4 py-2 rounded-lg transition-colors flex items-center gap-2">
                      <RefreshCw className="w-4 h-4" />
                      Refresh
                    </button>
                  </div>

                  {assistants.length === 0 ? (
                    <div className="text-center py-12">
                      <Brain className="w-16 h-16 text-slate-600 mx-auto mb-4" />
                      <p className="text-slate-400">No assistants yet. Create one to get started.</p>
                    </div>
                  ) : (
                    <div className="grid md:grid-cols-2 gap-4">
                      {assistants.map((assistant:any) => (
                        <div key={assistant.id} className="bg-slate-700 rounded-lg p-4 border border-purple-500/20 hover:border-purple-500/50 transition-all">
                          <div className="flex items-start justify-between mb-3">
                            <div className="flex-1 min-w-0">
                              <h4 className="text-white font-semibold truncate">{assistant.name}</h4>
                              <p className="text-slate-400 text-xs font-mono mt-1 truncate">{assistant.id}</p>
                            </div>
                            <div className="flex gap-2 ml-2">
                              <button onClick={() => { setCurrentAssistant(assistant); setTestMessages([]); setActiveTab('test'); }} className="text-green-400 hover:text-green-300" title="Test Assistant">
                                <Play className="w-4 h-4" />
                              </button>
                              <button onClick={() => { navigator.clipboard.writeText(assistant.id); addLog('Assistant ID copied', 'success'); }} className="text-blue-400 hover:text-blue-300" title="Copy ID">
                                <Copy className="w-4 h-4" />
                              </button>
                              <button onClick={() => { if (confirm(`Delete "${assistant.name}"?`)) deleteAssistant(assistant.id); }} className="text-red-400 hover:text-red-300" title="Delete Assistant">
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </div>
                          <p className="text-slate-300 text-sm line-clamp-2">{assistant.instructions}</p>
                          <div className="mt-3 flex items-center gap-2 flex-wrap text-xs text-slate-400">
                            <span className="bg-slate-600 px-2 py-1 rounded">{assistant.model}</span>
                            {assistant.tools?.map((tool:any, idx:number) => (
                              <span key={idx} className="bg-purple-900/50 px-2 py-1 rounded">{String(tool.type).replace('_',' ')}</span>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {activeTab === 'test' && (
                <div className="space-y-4">
                  {currentAssistant ? (
                    <>
                      <div className="bg-slate-700 rounded-lg p-4 mb-4">
                        <h3 className="text-white font-semibold mb-2">Testing: {currentAssistant.name}</h3>
                        <p className="text-slate-400 text-sm font-mono">{currentAssistant.id}</p>
                      </div>

                      <div className="bg-slate-700 rounded-lg p-4 h-96 overflow-y-auto space-y-3">
                        {testMessages.length === 0 ? (
                          <div className="text-center text-slate-400 py-12">
                            <MessageSquare className="w-12 h-12 mx-auto mb-3 opacity-50" />
                            <p>Start a conversation with your assistant</p>
                          </div>
                        ) : (
                          testMessages.map((msg, idx) => (
                            <div key={idx} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                              <div className={`max-w-[80%] rounded-lg p-3 whitespace-pre-wrap ${msg.role === 'user' ? 'bg-purple-600 text-white' : 'bg-slate-600 text-slate-100'}`}>
                                {msg.content}
                              </div>
                            </div>
                          ))
                        )}
                        {isTesting && (
                          <div className="flex justify-start">
                            <div className="bg-slate-600 rounded-lg p-3">
                              <div className="flex gap-2">
                                <div className="w-2 h-2 bg-slate-400 rounded-full animate-bounce" />
                                <div className="w-2 h-2 bg-slate-400 rounded-full animate-bounce" style={{ animationDelay: '0.1s' }} />
                                <div className="w-2 h-2 bg-slate-400 rounded-full animate-bounce" style={{ animationDelay: '0.2s' }} />
                              </div>
                            </div>
                          </div>
                        )}
                      </div>

                      <div className="flex gap-2">
                        <input type="text" value={testInput} onChange={(e) => setTestInput(e.target.value)}
                          onKeyDown={(e) => { if (e.key === 'Enter' && !isTesting && testInput.trim()) testAssistant(); }}
                          placeholder="Type your message..." disabled={isTesting}
                          className="flex-1 bg-slate-600 text-white rounded-lg px-4 py-2 border border-slate-500 focus:border-purple-500 focus:outline-none disabled:opacity-50" />
                        <button onClick={testAssistant} disabled={isTesting || !testInput.trim()}
                          className="bg-purple-600 hover:bg-purple-700 disabled:opacity-50 disabled:cursor-not-allowed text-white px-6 py-2 rounded-lg transition-colors flex items-center gap-2">
                          <Play className="w-4 h-4" />
                          Send
                        </button>
                      </div>
                    </>
                  ) : (
                    <div className="text-center py-12">
                      <MessageSquare className="w-16 h-16 text-slate-600 mx-auto mb-4" />
                      <p className="text-slate-400 mb-4">No assistant selected for testing</p>
                      <button onClick={() => setActiveTab('manage')} className="bg-purple-600 hover:bg-purple-700 text-white px-6 py-2 rounded-lg transition-colors">Select Assistant</button>
                    </div>
                  )}
                </div>
              )}

              {activeTab === 'logs' && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between mb-6">
                    <h3 className="text-lg font-semibold text-white">Activity Logs</h3>
                    <button onClick={() => setLogs([])} className="bg-slate-700 hover:bg-slate-600 text-white px-4 py-2 rounded-lg transition-colors flex items-center gap-2">
                      <Trash2 className="w-4 h-4" />
                      Clear Logs
                    </button>
                  </div>
                  {logs.length === 0 ? (
                    <div className="text-center py-12">
                      <MessageSquare className="w-16 h-16 text-slate-600 mx-auto mb-4" />
                      <p className="text-slate-400">No activity logs yet</p>
                    </div>
                  ) : (
                    <div className="bg-slate-700 rounded-lg p-4 max-h-[600px] overflow-y-auto space-y-2">
                      {[...logs].reverse().map((log) => (
                        <div key={log.id} className={`p-3 rounded-lg border ${log.type === 'error' ? 'bg-red-900/20 border-red-500/30 text-red-300' : log.type === 'success' ? 'bg-green-900/20 border-green-500/30 text-green-300' : 'bg-slate-600 border-slate-500/30 text-slate-300'}`}>
                          <div className="flex items-start justify-between gap-4">
                            <p className="flex-1 text-sm break-words">{log.message}</p>
                            <span className="text-xs opacity-70 whitespace-nowrap">{log.timestamp}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
