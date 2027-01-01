#!/usr/bin/env ruby
# Compares the saved score with the one the hosted check just made from the same spec.
#
# The whole score is compared, field by field, except the fields named in IGNORED. Each of
# those has a reason: it differs on every run or the hosted run does not produce it. Anything
# else that differs, including a field added later, fails the check.
require 'json'

REFRESH = 'make living-spec-refresh'

# [path pattern, reason, :text]. :any matches one key or index; :deep matches any depth below.
# :text means only the value is ignored: the field must still be there and hold text, because
# the scorer cannot read a saved score without it.
IGNORED = [
  [['commit'], 'the saved score names the commit it scored, one before the commit that saves it', :text],
  [['inputs', 'results_file'], 'a path', :text],
  [['inputs', 'results_digest'], 'digest of the test output, which holds timings that change every run', :text],
  [['inputs', 'digest'], 'digest over inputs that include the test output bytes', :text],
  [['inputs', 'requirements', :any, 'receipt_digest'], 'digest over the test output bytes', :text],
  [['inputs', 'mutation_digest'], 'the hosted score run makes no mutation evidence'],
  [['inputs', 'mutation_file'], 'the hosted score run makes no mutation evidence'],
  [['statuses', :any, 'mutation'], 'the hosted score run makes no mutation evidence'],
  [[:deep, 'duration_ms'], 'a time']
].freeze

def ignored(path)
  IGNORED.find do |pattern, _reason, _kind|
    if pattern.first == :deep
      path.last == pattern.last
    else
      pattern.length == path.length && pattern.zip(path).all? { |want, got| want == :any || want == got }
    end
  end
end

def ignored?(path) = !ignored(path).nil?

# The status rows are keyed by requirement id so a duplicate or missing row cannot hide.
def normalize(status, label)
  rows = status.fetch('statuses')
  ids = rows.map { |row| row.fetch('id') }
  duplicates = ids.tally.select { |_, count| count > 1 }.keys.sort
  raise "#{label} lists #{duplicates.join(', ')} more than once in its status rows" unless duplicates.empty?

  status.merge('statuses' => rows.to_h { |row| [row.fetch('id'), row] })
end

def walk(saved, fresh, path, out)
  if saved.is_a?(Hash) && fresh.is_a?(Hash)
    (saved.keys | fresh.keys).each do |key|
      here = path + [key]
      if (rule = ignored(here))
        text = saved[key].is_a?(String) && !saved[key].empty?
        out << [here, 'is missing or not text'] if rule[2] == :text && !text
        next
      end

      if !saved.key?(key)
        out << [here, 'added']
      elsif !fresh.key?(key)
        out << [here, 'removed']
      else
        walk(saved[key], fresh[key], here, out)
      end
    end
  elsif saved.is_a?(Array) && fresh.is_a?(Array) && saved.length == fresh.length
    saved.each_index { |index| walk(saved[index], fresh[index], path + [index], out) }
  elsif saved != fresh
    out << [path, 'changed']
  end
end

def describe(path, kind)
  id = path.find { |part| part.is_a?(String) && part.match?(/\ALS-\d+\z/) }
  where = path.join('/')
  return "#{id}: new, not in the saved score" if kind == 'added' && path.length <= 3 && id && path.last == id
  return "#{id}: removed from the spec, still in the saved score" if kind == 'removed' && path.length <= 3 && id && path.last == id
  return "#{id}: requirement text changed" if path.last == 'revision' && id
  return "tool version: saved score differs (#{where})" if path == %w[inputs tool_version]

  "#{where} #{kind}"
end

def differences(saved, fresh)
  out = []
  walk(normalize(saved, 'the saved score'), normalize(fresh, 'the fresh score'), [], out)
  out.map { |path, kind| describe(path, kind) }.uniq
end

if $PROGRAM_NAME == __FILE__
  if ARGV.length != 2
    warn 'usage: compare-saved-score.rb <saved status.json> <fresh status.json>'
    exit 64
  end

  begin
    changes = differences(JSON.parse(File.read(ARGV[0])), JSON.parse(File.read(ARGV[1])))
  rescue StandardError => e
    warn "The saved score could not be compared (#{e.class}: #{e.message}). Run `#{REFRESH}` and commit the result."
    exit 1
  end

  if changes.empty?
    puts 'The saved score matches a fresh one.'
    exit 0
  end

  warn 'The saved score in living-spec/living-spec/status.json is out of date:'
  changes.first(40).each { |line| warn "  #{line}" }
  warn "  ... and #{changes.length - 40} more" if changes.length > 40
  warn "Run `#{REFRESH}` and commit the result."
  exit 1
end
