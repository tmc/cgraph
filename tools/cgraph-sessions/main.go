// Command cgraph-sessions collects selected Claude Code and Codex logs for cgraph serve.
package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/tmc/cc"
)

func main() {
	log.SetFlags(0)
	log.SetPrefix("cgraph-sessions: ")
	repo := flag.String("repo", "", "indexed repository name")
	var roots []string
	flag.Func("root", "checkout or historical worktree (repeatable)", func(s string) error {
		if s == "" {
			return errors.New("empty root")
		}
		p, err := filepath.Abs(s)
		if err != nil {
			return err
		}
		p, err = resolve(p)
		if err != nil {
			return err
		}
		roots = append(roots, p)
		return nil
	})
	watch := flag.String("watch", "", "atomically update a private .json snapshot")
	observe := flag.Bool("observe", false, "read ccobserve events from stdin instead of log files")
	flag.Usage = func() {
		fmt.Fprintln(os.Stderr, "usage: cgraph-sessions -repo name -root dir [-watch out.json] (-observe | path ...)")
		flag.PrintDefaults()
	}
	flag.Parse()
	if *repo == "" || len(roots) == 0 || *observe != (flag.NArg() == 0) || (*watch != "" && filepath.Ext(*watch) != ".json") {
		flag.Usage()
		os.Exit(2)
	}
	slices.SortFunc(roots, func(a, b string) int { return len(b) - len(a) })
	c := collector{repo: *repo, roots: roots}
	if *observe {
		if err := c.stream(os.Stdin, *watch); err != nil {
			log.Fatal(err)
		}
		return
	}
	var last []file
	for {
		files, err := discover(flag.Args(), *watch)
		if err == nil && (last == nil || !slices.Equal(files, last)) {
			c.reset()
			for _, f := range files {
				if err = c.read(f.path); err != nil {
					break
				}
			}
			if err == nil {
				err = c.publish(*watch)
			}
			if err == nil {
				last = files
			}
		}
		if err != nil {
			if *watch == "" {
				log.Fatal(err)
			}
			log.Printf("snapshot unchanged: %v", err)
		}
		if *watch == "" {
			return
		}
		time.Sleep(3 * time.Second)
	}
}

// Resolve existing ancestors even for deleted files and worktrees.
func resolve(path string) (string, error) {
	p, err := filepath.EvalSymlinks(path)
	if err == nil {
		return p, nil
	}
	if !errors.Is(err, fs.ErrNotExist) || filepath.Dir(path) == path {
		return "", err
	}
	if _, e := os.Lstat(path); e == nil {
		return "", err
	} // dangling symlink
	parent, err := resolve(filepath.Dir(path))
	if err != nil {
		return "", err
	}
	return filepath.Join(parent, filepath.Base(path)), nil
}

type file struct {
	path     string
	size     int64
	modified time.Time
}

func discover(inputs []string, out string) ([]file, error) {
	files := []file{}
	dest, _ := filepath.Abs(out)
	for _, input := range inputs {
		root, err := filepath.Abs(input)
		if err != nil {
			return nil, err
		}
		err = filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			if d.IsDir() || path != root && (filepath.Ext(path) != ".jsonl" || !d.Type().IsRegular()) {
				return nil
			}
			info, err := d.Info()
			if err != nil {
				return err
			}
			if !info.Mode().IsRegular() || path == dest {
				return fmt.Errorf("invalid input %s", path)
			}
			files = append(files, file{path, info.Size(), info.ModTime()})
			return nil
		})
		if err != nil {
			return nil, err
		}
	}
	slices.SortFunc(files, func(a, b file) int { return strings.Compare(a.path, b.path) })
	return slices.Compact(files), nil
}

func scan(r io.Reader, consume func([]byte) error) error {
	s := bufio.NewScanner(r)
	s.Buffer(nil, cc.MaxLineSize)
	for n := 1; s.Scan(); n++ {
		if err := consume(s.Bytes()); err != nil {
			return fmt.Errorf("line %d: %w", n, err)
		}
	}
	return s.Err()
}

func (c *collector) publish(path string) error {
	data := c.snapshot()
	if path == "" {
		return json.NewEncoder(os.Stdout).Encode(data)
	}
	f, err := os.CreateTemp(filepath.Dir(path), ".sessions-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	err = json.NewEncoder(f).Encode(data)
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(f.Name(), path)
}
