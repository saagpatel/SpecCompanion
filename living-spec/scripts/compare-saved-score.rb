#!/usr/bin/env ruby
# Compares the saved score with the one the hosted check just made from the same spec.
# Only what a person decides counts: requirement ids, revisions, linked tests, badge
# colors and the tool version. Timings, result-file bytes, the commit field and
# mutation fields differ on every run or are not produced there, so they are ignored.
require 'json'

REFRESH = 'make living-spec-refresh'

def fingerprint(path)
  status = JSON.parse(File.read(path))
  inputs = status.fetch('inputs')
  rows = status.fetch('statuses')
  ids = rows.map { |entry| entry.fetch('id') }
  duplicates = ids.tally.select { |_, count| count > 1 }.keys.sort
  raise "#{path} lists #{duplicates.join(', ')} more than once in its status rows" unless duplicates.empty?

  input_ids = inputs.fetch('requirements').keys
  unless ids.sort == input_ids.sort
    odd = ((ids - input_ids) | (input_ids - ids)).sort
    raise "#{path} status rows and inputs disagree about #{odd.join(', ')}"
  end

  by_id = rows.to_h { |entry| [entry.fetch('id'), entry] }
  requirements = inputs.fetch('requirements').to_h do |id, entry|
    row = by_id.fetch(id)
    [id, {
      'revision' => entry.fetch('revision'),
      'tests' => entry.fetch('test_ids').sort,
      'shown_tests' => row.fetch('tests').map { |test| test.fetch('test_id') }.sort,
      'badge' => row.fetch('badge')
    }]
  end
  { 'tool_version' => inputs.fetch('tool_version'), 'requirements' => requirements }
end

def differences(saved, fresh)
  found = []
  if saved['tool_version'] != fresh['tool_version']
    found << "tool version: saved #{saved['tool_version']}, now #{fresh['tool_version']}"
  end
  saved_reqs = saved['requirements']
  fresh_reqs = fresh['requirements']
  (fresh_reqs.keys - saved_reqs.keys).sort.each { |id| found << "#{id}: new, not in the saved score" }
  (saved_reqs.keys - fresh_reqs.keys).sort.each { |id| found << "#{id}: removed from the spec, still in the saved score" }
  (saved_reqs.keys & fresh_reqs.keys).sort.each do |id|
    old = saved_reqs[id]
    now = fresh_reqs[id]
    found << "#{id}: requirement text changed" if old['revision'] != now['revision']
    found << "#{id}: linked tests changed" if old['tests'] != now['tests']
    found << "#{id}: tests shown in the report changed" if old['shown_tests'] != now['shown_tests']
    found << "#{id}: badge was #{old['badge']}, now #{now['badge']}" if old['badge'] != now['badge']
  end
  found
end

if ARGV.length != 2
  warn 'usage: compare-saved-score.rb <saved status.json> <fresh status.json>'
  exit 64
end

begin
  changes = differences(fingerprint(ARGV[0]), fingerprint(ARGV[1]))
rescue StandardError => e
  warn "The saved score could not be compared (#{e.class}: #{e.message}). Run `#{REFRESH}` and commit the result."
  exit 1
end

if changes.empty?
  puts 'The saved score matches a fresh one.'
  exit 0
end

warn 'The saved score in living-spec/living-spec/status.json is out of date:'
changes.each { |line| warn "  #{line}" }
warn "Run `#{REFRESH}` and commit the result."
exit 1
