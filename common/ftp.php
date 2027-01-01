<?php

namespace common;
class FTPClient
{
	private static $instances = [];
	public $ftp_conn;
	private $config;
	private $remote_base_path;

	private function __construct($domain)
	{
		$this->config = $this->getConfigForDomain($domain);

		if ($this->config === null) {
			trigger_error("No FTP configuration found for domain: $domain", E_USER_WARNING);
			return;
		}

		$this->remote_base_path = rtrim($this->config['remotePath'], '/');

		$this->connect();
	}

	public static function getInstance($domain)
	{
		if (!isset(self::$instances[$domain])) {
			self::$instances[$domain] = new self($domain);
		}
		return self::$instances[$domain];
	}

	public static function newConnection($domain)
	{
		return new self($domain);
	}

	private function getConfigForDomain($domain)
	{
		/*
		// OLD CONFIG (sftp.json) - kept for reference, no longer used
		// Path to the sftp.json file
		$json_file = DR_PARAMETER . '/.vscode/sftp.json';

		if (!file_exists($json_file)) {
			trigger_error('FTP configuration file not found.', E_USER_WARNING);
			return null;
		}

		// Read and decode the JSON configuration
		$json_content = file_get_contents($json_file);
		$ftp_configs = json_decode($json_content, true);

		if ($ftp_configs === null) {
			trigger_error('Failed to decode FTP configuration JSON.', E_USER_WARNING);
			return null;
		}

		// Find the FTP configuration for the extracted domain
		foreach ($ftp_configs as $entry) {
			if (isset($entry['name']) && strtolower($entry['name']) === strtolower($domain)) {
				return $entry;
			}
		}

		return null;
		*/

		// NEW CONFIG: rclone.conf at the root of the project.
		// Example:
		//   [my-server]
		//   type = ftp
		//   host = 213.158.90.222
		//   user = j197464paa
		//   port = 21
		//   explicit_tls = true
		//   pass-visible = <plain password>   <-- use this one (pass is rclone-obscured)
		//   [my-project]
		//   type = alias
		//   remote = my-server:httpdocs
		$config_file = DR_PARAMETER . '/rclone.conf';

		if (!file_exists($config_file)) {
			trigger_error('rclone.conf configuration file not found.', E_USER_WARNING);
			return null;
		}

		// Manual INI parser: rclone.conf values can contain characters (!, *, #, ;, =)
		// that parse_ini_file() may interpret, so we keep the raw values.
		$lines = @file($config_file, FILE_IGNORE_NEW_LINES);
		if ($lines === false) {
			trigger_error('Failed to read rclone.conf.', E_USER_WARNING);
			return null;
		}

		$sections = [];
		$current = null;

		foreach ($lines as $line) {
			$line = trim($line);

			if ($line === '' || $line[0] === ';' || $line[0] === '#') {
				continue;
			}

			if (preg_match('/^\[(.+)\]$/', $line, $matches)) {
				$current = trim($matches[1]);
				$sections[$current] = [];
				continue;
			}

			if ($current === null) {
				continue;
			}

			$separator = strpos($line, '=');
			if ($separator === false) {
				continue;
			}

			$key = trim(substr($line, 0, $separator));
			$value = trim(substr($line, $separator + 1));

			if (strlen($value) >= 2 && $value[0] === '"' && substr($value, -1) === '"') {
				$value = substr($value, 1, -1);
			}

			$sections[$current][$key] = $value;
		}

        $name = 'my-project';
        $visited = [];
        $paths = [];
        while (true) {
            if (isset($visited[$name]) || !isset($sections[$name])) {
                throw new \RuntimeException('Missing remote or alias cycle: ' . $name);
            }
            $visited[$name] = true;
            $server = $sections[$name];
            $type = strtolower(trim($server['type'] ?? ''));
            if ($type !== 'alias') break;
            $remote = $server['remote'] ?? '';
            $separator = strpos($remote, ':');
            if ($separator === false || $separator < 2) throw new \RuntimeException('Invalid alias: ' . $name);
            array_unshift($paths, trim(substr($remote, $separator + 1), '/'));
            $name = substr($remote, 0, $separator);
        }
        if ($type !== 'ftp') throw new \RuntimeException('my-project must resolve to an FTP backend.');
        $remote_path = implode('/', array_filter($paths, static fn($part) => $part !== ''));
        if (!isset($server['pass-visible'])) throw new \RuntimeException('PHP FTP requires pass-visible.');
		return [
			'name' => $domain,
			'host' => isset($server['host']) ? trim($server['host']) : '',
			'username' => isset($server['user']) ? trim($server['user']) : '',
			// rclone stores the readable password in "pass-visible"; "pass" is obscured.
			'password' => isset($server['pass-visible']) ? trim($server['pass-visible']) : '',
			'port' => isset($server['port']) ? (int) trim($server['port']) : 21,
			'remotePath' => '/' . $remote_path,
			// TLS
			'tls' => $this->toBool($server['tls'] ?? false),                       // implicit FTPS (port 990)
			'explicit_tls' => $this->toBool($server['explicit_tls'] ?? false),     // explicit FTPS (AUTH TLS)
			'no_check_certificate' => $this->toBool($server['no_check_certificate'] ?? false),
			'disable_tls13' => $this->toBool($server['disable_tls13'] ?? false),
			// Connection behaviour
			'passive' => array_key_exists('passive', $server) ? $this->toBool($server['passive']) : true,
			'disable_epsv' => $this->toBool($server['disable_epsv'] ?? false),
			'disable_mlsd' => $this->toBool($server['disable_mlsd'] ?? false),
			'disable_utf8' => $this->toBool($server['disable_utf8'] ?? false),
			'writing_mdtm' => $this->toBool($server['writing_mdtm'] ?? false),
			'force_list_hidden' => $this->toBool($server['force_list_hidden'] ?? false),
			// Read and stored for completeness. PHP's FTP extension cannot enforce these:
			// concurrency / idle_timeout / close_timeout / shut_timeout / tls_cache_size /
			// allow_insecure_tls_ciphers / no_check_upload / encoding / socks_proxy / http_proxy
			'concurrency' => isset($server['concurrency']) ? (int) trim($server['concurrency']) : 0,
			'idle_timeout' => isset($server['idle_timeout']) ? trim($server['idle_timeout']) : '',
			'close_timeout' => isset($server['close_timeout']) ? trim($server['close_timeout']) : '',
			'shut_timeout' => isset($server['shut_timeout']) ? trim($server['shut_timeout']) : '',
			'tls_cache_size' => isset($server['tls_cache_size']) ? (int) trim($server['tls_cache_size']) : 0,
			'encoding' => isset($server['encoding']) ? trim($server['encoding']) : '',
			'description' => isset($server['description']) ? trim($server['description']) : ''
		];
	}

	private function toBool($value)
	{
		if (is_bool($value)) {
			return $value;
		}

		return in_array(strtolower(trim((string) $value)), ['1', 'true', 'yes', 'on'], true);
	}

	private function connect()
	{
		$host = $this->config['host'];
		$username = $this->config['username'];
		$password = $this->config['password'];
		$port = isset($this->config['port']) ? (int) $this->config['port'] : 21;
		$timeout = 90; // seconds

		// rclone "explicit_tls" = FTPS (AUTH TLS) -> ftp_ssl_connect()
		// rclone "tls" = implicit FTPS. PHP's ftp extension has no implicit TLS support,
		// reject implicit TLS rather than silently changing the transport.
		$useTls = !empty($this->config['explicit_tls']) || !empty($this->config['tls']);

        if (!empty($this->config['tls'])) {
            throw new \RuntimeException('Implicit FTPS is unsupported; configure explicit_tls instead.');
        }
        $this->ftp_conn = $useTls
            ? @ftp_ssl_connect($host, $port, $timeout)
            : @ftp_connect($host, $port, $timeout);
		if (!$this->ftp_conn) {
			trigger_error("Could not connect to FTP server: $host", E_USER_WARNING);
			return;
		}

		// Login to the FTP server
		$login_result = ftp_login($this->ftp_conn, $username, $password);
		if (!$login_result) {
			ftp_close($this->ftp_conn);
			$this->ftp_conn = null;
			trigger_error('FTP login failed.', E_USER_WARNING);
			return;
		}

		// rclone "passive": only passive mode is supported by the backend.
		// PHP always uses extended passive (EPSV) here; "disable_epsv" cannot be forced.
		ftp_pasv($this->ftp_conn, $this->config['passive'] !== false);

		// rclone "disable_utf8": toggles the UTF-8 option on the control channel
		if (!empty($this->config['disable_utf8'])) {
			@ftp_raw($this->ftp_conn, 'OPTS UTF8 OFF');
		} else {
			@ftp_raw($this->ftp_conn, 'OPTS UTF8 ON');
		}
	}

	public function getFileMTime($remote_file_path)
	{
		if (!$this->ftp_conn) {
			trigger_error('No FTP connection available.', E_USER_WARNING);
			return false;
		}

		// Get remote file modification time
		$remote_mtime = @ftp_mdtm($this->ftp_conn, $remote_file_path);
		if ($remote_mtime == -1) {
			return false;
		}

		return $remote_mtime;
	}

	public function getRemoteFilePath($path)
	{
		// Check if the path is absolute
		if (preg_match('/^([a-zA-Z]:[\\\\\/]|\\\\\\\\|\/)/', $path)) {
			// Convert absolute path to relative path
			$baseDir = realpath(DR_PARAMETER); // Assuming DR_PARAMETER is your base directory
			$path = str_replace('\\', '/', $path); // Normalize directory separators
			$baseDir = str_replace('\\', '/', $baseDir); // Normalize directory separators

			if (strpos($path, $baseDir) === 0) {
				$path = substr($path, strlen($baseDir) + 1); // +1 to remove the leading slash
			} else {
				trigger_error('Path is outside the base directory.', E_USER_WARNING);
				return false;
			}
		}

		// Determine the path relative to the remotePath
		$remainder_path = preg_replace('/^\.\.\/\.\.\/[^\/]+\//', '', $path, 1);

		// Build the full remote file path
		$remote_file_path = $this->remote_base_path . '/' . $remainder_path;

		return $remote_file_path;
	}

	public function getFileContents($remote_file_path)
	{
		if (!$this->ftp_conn) {
			trigger_error('No FTP connection available.', E_USER_WARNING);
			return false;
		}

		// Create a temporary memory stream
		$temp_handle = fopen('php://temp', 'r+');
		if (!$temp_handle) {
			trigger_error('Failed to create temporary stream.', E_USER_WARNING);
			return false;
		}

		// Retrieve the remote file into the temporary stream
		$retrieved = ftp_fget($this->ftp_conn, $temp_handle, $remote_file_path, FTP_BINARY, 0);
		if (!$retrieved) {
			fclose($temp_handle);
			trigger_error("Failed to retrieve remote file: $remote_file_path", E_USER_WARNING);
			return false;
		}

		// Rewind the stream and get the contents
		rewind($temp_handle);
		$remote_contents = stream_get_contents($temp_handle);
		fclose($temp_handle);

		return $remote_contents;
	}

	public function createRemoteDirectory($remote_dir)
	{
		if (!$this->ftp_conn) return false;
		$remote_dir = rtrim(str_replace('\\', '/', $remote_dir), '/');
		$original = @ftp_pwd($this->ftp_conn);
		try {
			if (@ftp_chdir($this->ftp_conn, $remote_dir)) return true;
			$base = rtrim($this->remote_base_path, '/');
			if ($remote_dir !== $base && !str_starts_with($remote_dir, $base . '/')) return false;
			// The configured website root must already exist; never create account parents.
			if (!@ftp_chdir($this->ftp_conn, $base)) return false;
			$relative = ltrim(substr($remote_dir, strlen($base)), '/');
			$path = $base;
			foreach (explode('/', $relative) as $part) {
				if ($part === '') continue;
				if ($part === '.' || $part === '..') return false;
				$path .= '/' . $part;
				if (!@ftp_chdir($this->ftp_conn, $path)) {
					// Recheck the directory after attempting to create it.
					@ftp_mkdir($this->ftp_conn, $path);
					if (!@ftp_chdir($this->ftp_conn, $path)) return false;
				}
			}
			return true;
		} finally {
			if ($original !== false) @ftp_chdir($this->ftp_conn, $original);
		}
	}

	public function putFileContents($remote_file_path, $data)
	{
		if (!$this->ftp_conn) {
			trigger_error('No FTP connection available.', E_USER_WARNING);
			return false;
		}

		// Create a temporary memory stream and write data to it
		$temp_handle = fopen('php://temp', 'r+');
		if (!$temp_handle) {
			trigger_error('Failed to create temporary stream.', E_USER_WARNING);
			return false;
		}

		fwrite($temp_handle, $data);
		rewind($temp_handle);

		// Upload the file from the temporary stream
		$uploaded = ftp_fput($this->ftp_conn, $remote_file_path, $temp_handle, FTP_BINARY, 0);
		fclose($temp_handle);

		if (!$uploaded) {
			trigger_error("Failed to upload file: $remote_file_path", E_USER_WARNING);
			return false;
		}

		return true;
	}

	public function getFileSize($remote_file_path)
	{
		if (!$this->ftp_conn) {
			trigger_error('No FTP connection available.', E_USER_WARNING);
			return false;
		}

		// Get the size of the remote file
		$size = @ftp_size($this->ftp_conn, $remote_file_path);
		if ($size == -1) {
			return false;
		}

		return $size;
	}

	public function deleteFile($remote_file_path)
	{
		if (!$this->ftp_conn) {
			trigger_error('No FTP connection available.', E_USER_WARNING);
			return false;
		}

		// Delete the remote file
		$deleted = ftp_delete($this->ftp_conn, $remote_file_path);

		if (!$deleted) {
			trigger_error("Failed to delete file: $remote_file_path", E_USER_WARNING);
			return false;
		}

		return true;
	}

	public function getRemoteBasePath()
	{
		return $this->remote_base_path;
	}

	public function getConfig()
	{
		return $this->config;
	}

	public function listDirectoryEntries($remote_dir)
	{
		for ($attempt = 0; $attempt < 4; $attempt++) {
			if (!$this->ftp_conn && !$this->reconnect()) return false;
			$entries = @ftp_mlsd($this->ftp_conn, $remote_dir);
			if ($entries !== false) return $entries;
			if ($attempt < 3) $this->reconnect();
		}
		return false;
	}

	public function listDirectory($remote_dir)
	{
		if (!$this->ftp_conn) {
			trigger_error('No FTP connection available.', E_USER_WARNING);
			return false;
		}

		// rclone uses MLSD unless it is disabled or hidden files are forced with LIST -a
		if (empty($this->config['disable_mlsd']) && empty($this->config['force_list_hidden']) && function_exists('ftp_mlsd')) {
			$entries = @ftp_mlsd($this->ftp_conn, $remote_dir);
			if ($entries !== false) {
				$names = [];
				foreach ($entries as $entry) {
					if (isset($entry['name']) && $entry['name'] !== '.' && $entry['name'] !== '..') {
						$names[] = $entry['name'];
					}
				}

				return $names;
			}
		}

		// rclone "force_list_hidden" -> LIST -a
		$directory = empty($this->config['force_list_hidden']) ? $remote_dir : '-a ' . $remote_dir;
		$names = @ftp_nlist($this->ftp_conn, $directory);

		if ($names === false) {
			return false;
		}

		return array_values(array_filter($names, static function ($name) {
			$base = basename($name);
			return $base !== '.' && $base !== '..' && $base !== '';
		}));
	}

	public function setModificationTime($remote_file_path, $timestamp)
	{
		// rclone "writing_mdtm" (VsFtpd quirk)
		if (!$this->ftp_conn) {
			return false;
		}

		$response = @ftp_raw($this->ftp_conn, (!empty($this->config['writing_mdtm']) ? 'MDTM ' : 'MFMT ') . gmdate('YmdHis', $timestamp) . ' ' . $remote_file_path);

		return is_array($response) && !empty($response) && strpos((string) $response[0], '2') === 0;
	}

	public function reconnect()
	{
		if ($this->ftp_conn) @ftp_close($this->ftp_conn);
		$this->ftp_conn = null;
		$this->connect();
		return (bool) $this->ftp_conn;
	}

	public function __destruct()
	{
		if ($this->ftp_conn) {
			// Some FTPS servers close without a TLS close_notify during shutdown.
			@ftp_close($this->ftp_conn);
		}
	}
}

function file_get_contents_or_ftp($relative_path, $server_only = false)
{
	if ($server_only) {
		// Initialize these variables as we still need them for error handling
		$local_exists = false;
		$local_contents = false;
	} else {
		// Path to the local file
		$local_file = $relative_path;

		// Check if the local file exists
		$local_exists = file_exists($local_file);

		// Initialize local file variables
		$local_mtime = 0;
		$local_contents = '';

		if ($local_exists) {
			// Get local file modification time and contents
			$local_mtime = filemtime($local_file);
			$local_contents = file_get_contents($local_file);
		}
	}

	// Extract the domain from the given path using regex
	if (preg_match('/(?:^|\/)([a-zA-Z0-9-]+\.[a-zA-Z]{2,})(?:\/|$)/', str_replace('\\', '/', $relative_path), $matches)) {
		$domain = $matches[1];
	} else {
		trigger_error('Invalid path format: domain not found.', E_USER_WARNING);
		return $local_exists ? $local_contents : false;
	}

	// Get FTPClient instance for the domain
	$ftpClient = FTPClient::getInstance($domain);

	if (!$ftpClient || !$ftpClient->ftp_conn) {
		trigger_error('Could not establish FTP connection.', E_USER_WARNING);
		return $local_exists ? $local_contents : false;
	}

	// Get the remote file path
	$remote_file_path = $ftpClient->getRemoteFilePath($relative_path);

	// Get remote file modification time
	$remote_mtime = $ftpClient->getFileMTime($remote_file_path);
	if ($remote_mtime === false) {
		// If we can't get remote file mtime, return local file if it exists
		return $local_exists ? $local_contents : false;
	}

	if ($server_only) {
		// Get remote file contents
		$remote_contents = $ftpClient->getFileContents($remote_file_path);
		if ($remote_contents === false) {
			// If we can't read remote file, return local file if it exists
			return $local_exists ? $local_contents : false;
		}
		return $remote_contents;
	} else {
		// Compare modification times and return the newer file's contents
		if ($local_exists && $local_mtime >= $remote_mtime) {
			// Local file is newer or same age
			return $local_contents;
		} else {
			// Get remote file contents
			$remote_contents = $ftpClient->getFileContents($remote_file_path);
			if ($remote_contents === false) {
				// If we can't read remote file, return local file if it exists
				return $local_exists ? $local_contents : false;
			}
			// Remote file is newer
			return $remote_contents;
		}
	}
}

function filemtime_from_ftp($relative_path)
{

	// Extract the domain from the given path using regex
	if (preg_match('/(?:^|\/)([a-zA-Z0-9-]+\.[a-zA-Z]{2,})(?:\/|$)/', str_replace('\\', '/', $relative_path), $matches)) {
		$domain = $matches[1];
	} else {
		trigger_error('Invalid path format: domain not found.', E_USER_WARNING);
		return false;
	}

	// Get the FTP client instance for the domain
	$ftpClient = FTPClient::getInstance($domain);

	if (!$ftpClient) {
		return false;
	}

	// Get the full remote file path
	$remote_file_path = $ftpClient->getRemoteFilePath($relative_path);

	// Get remote file modification time
	return $ftpClient->getFileMTime($remote_file_path);
}

function filesize_from_ftp($relative_path)
{
	// Extract the domain from the given path using regex
	if (preg_match('/(?:^|\/)([a-zA-Z0-9-]+\.[a-zA-Z]{2,})(?:\/|$)/', str_replace('\\', '/', $relative_path), $matches)) {
		$domain = $matches[1];
	} else {
		trigger_error('Invalid path format: domain not found.', E_USER_WARNING);
		return false;
	}

	// Get FTPClient instance for the domain
	$ftpClient = FTPClient::getInstance($domain);

	if (!$ftpClient || !$ftpClient->ftp_conn) {
		trigger_error('Could not establish FTP connection.', E_USER_WARNING);
		return false;
	}

	// Get the remote file path
	$remote_file_path = $ftpClient->getRemoteFilePath($relative_path);

	// Get the size of the remote file
	$size = $ftpClient->getFileSize($remote_file_path);
	if ($size === false) {
		// Error already triggered inside getFileSize method
		return false;
	}

	return $size;
}

function file_put_contents_with_ftp($relative_path, $data = null, $server_only = false)
{
	// Determine if we're reading or writing based on whether $data is null
	$isReading = is_null($data);

	if (!$server_only) {
		// Path to the local file
		$local_file = $relative_path;

		if ($isReading) {
			// For reading: check if the local file exists
			$local_exists = file_exists($local_file);
			$local_mtime = $local_exists ? filemtime($local_file) : 0;
			$local_contents = $local_exists ? file_get_contents($local_file) : false;
		} else {
			// For writing: write data to the local file
			if (file_put_contents($local_file, $data) === false) {
				trigger_error("Failed to write to local file: $local_file", E_USER_WARNING);
			}
		}
	} else {
		$local_exists = false;
		$local_mtime = 0;
		$local_contents = false;
	}

	// Extract the domain from the given path using regex
	if (preg_match('/(?:^|\/)([a-zA-Z0-9-]+\.[a-zA-Z]{2,})(?:\/|$)/', str_replace('\\', '/', $relative_path), $matches)) {
		$domain = $matches[1];
	} else {
		trigger_error('Invalid path format: domain not found.', E_USER_WARNING);
		return $isReading ? ($local_exists ? $local_contents : false) : false;
	}

	// Get FTPClient instance for the domain
	$ftpClient = FTPClient::getInstance($domain);

	if (!$ftpClient || !$ftpClient->ftp_conn) {
		trigger_error('Could not establish FTP connection.', E_USER_WARNING);
		return $isReading ? ($local_exists ? $local_contents : false) : false;
	}

	// Get the remote file path
	$remote_file_path = $ftpClient->getRemoteFilePath($relative_path);

	if ($isReading) {
		// Reading from remote
		$remote_mtime = $ftpClient->getFileMTime($remote_file_path);
		if ($remote_mtime === false) {
			// If we can't get remote file mtime, return local file if it exists
			return $local_exists ? $local_contents : false;
		}

		// Decide whether to use local or remote file based on modification time
		if ($local_exists && $local_mtime >= $remote_mtime) {
			// Local file is newer or same age
			return $local_contents;
		} else {
			// Get remote file contents
			$remote_contents = $ftpClient->getFileContents($remote_file_path);
			if ($remote_contents === false) {
				// If we can't read remote file, return local file if it exists
				return $local_exists ? $local_contents : false;
			}
			return $remote_contents;
		}
	} else {
		// Writing to remote
		// Ensure the remote directory exists
		$remote_dir = dirname($remote_file_path);
		if (!$ftpClient->createRemoteDirectory($remote_dir)) {
			trigger_error("Failed to ensure remote directory exists: $remote_dir", E_USER_WARNING);
			return false;
		}

		// Upload the file
		if (!$ftpClient->putFileContents($remote_file_path, $data)) {
			trigger_error("Failed to upload file: $remote_file_path", E_USER_WARNING);
			return false;
		}

		// rclone "writing_mdtm": keep the local modification time on the server
		if (!empty($ftpClient->getConfig()['writing_mdtm']) && !$server_only && file_exists($local_file)) {
			$ftpClient->setModificationTime($remote_file_path, filemtime($local_file));
		}

		return true;
	}
}

function unlink_with_ftp($relative_path)
{
	// First unlink the local file
	if (file_exists($relative_path)) {
		unlink($relative_path);
	}

	// Extract the domain from the given path using regex
	if (preg_match('/(?:^|\/)([a-zA-Z0-9-]+\.[a-zA-Z]{2,})(?:\/|$)/', str_replace('\\', '/', $relative_path), $matches)) {
		$domain = $matches[1];
	} else {
		trigger_error('Invalid path format: domain not found.', E_USER_WARNING);
		return false;
	}

	// Get FTPClient instance for the domain
	$ftpClient = FTPClient::getInstance($domain);

	if (!$ftpClient || !$ftpClient->ftp_conn) {
		trigger_error('Could not establish FTP connection.', E_USER_WARNING);
		return false;
	}

	// Get the remote file path
	$remote_file_path = $ftpClient->getRemoteFilePath($relative_path);

	// Delete the remote file
	$deleted = $ftpClient->deleteFile($remote_file_path);

	if ($deleted) {
		// Get the remote directory path
		$remote_dir_path = dirname($remote_file_path);

		// Continue deleting parent directories if they are empty and above the base path
		while ($remote_dir_path !== $ftpClient->getRemoteBasePath()) {
			// List the directory (MLSD, or LIST -a when force_list_hidden is set)
			$file_list = $ftpClient->listDirectory($remote_dir_path);

			if ($file_list !== false) {
				$files = $file_list;

				if (empty($files)) {
					// Directory is empty, attempt to delete it
					$dir_deleted = @ftp_rmdir($ftpClient->ftp_conn, $remote_dir_path);
					if (!$dir_deleted) {
						trigger_error("Failed to delete empty directory: $remote_dir_path", E_USER_WARNING);
						// Stop if unable to delete the directory
						break;
					}
					// Move up to the parent directory
					$remote_dir_path = dirname($remote_dir_path);
				} else {
					// Directory is not empty, stop deleting
					break;
				}
			} else {
				trigger_error("Failed to list directory: $remote_dir_path", E_USER_WARNING);
				// Stop if unable to list the directory
				break;
			}
		}
	} else {
		trigger_error("Failed to delete file: $remote_file_path", E_USER_WARNING);
	}

	return $deleted;
}

/**
 * Function to change permissions of a remote file over FTP.
 *
 * @param string $relative_path The relative path to the remote file (e.g., "../../theodora.com/path/path/path/index.html").
 * @param int $mode The new permissions mode (e.g., 0755).
 * @return bool True on success, false on failure.
 */
function chmod_on_ftp($relative_path, $mode)
{

	// Extract the domain from the given path using regex
	if (preg_match('/(?:^|\/)([a-zA-Z0-9-]+\.[a-zA-Z]{2,})(?:\/|$)/', str_replace('\\', '/', $relative_path), $matches)) {
		$domain = $matches[1];
	} else {
		trigger_error('Invalid path format: domain not found.', E_USER_WARNING);
		return false;
	}

	/*
	// OLD CONFIG (sftp.json) - kept for reference, no longer used
	// Path to the sftp.json file
	$json_file = DR_PARAMETER . '/sftp.json'; // Adjust the path if necessary

	if (!file_exists($json_file)) {
		trigger_error('FTP configuration file not found.', E_USER_WARNING);
		return false;
	}

	// Read and decode the JSON configuration
	$json_content = file_get_contents($json_file);
	$ftp_configs = json_decode($json_content, true);

	if ($ftp_configs === null) {
		trigger_error('Failed to decode FTP configuration JSON.', E_USER_WARNING);
		return false;
	}

	// Find the FTP configuration for the extracted domain
	$config = null;
	foreach ($ftp_configs as $entry) {
		if (isset($entry['name']) && strtolower($entry['name']) === strtolower($domain)) {
			$config = $entry;
			break;
		}
	}

	if ($config === null) {
		trigger_error("No FTP configuration found for domain: $domain", E_USER_WARNING);
		return false;
	}

	// Validate required FTP connection details
	if (!isset($config['host'], $config['username'], $config['password'], $config['remotePath'])) {
		trigger_error('Incomplete FTP configuration.', E_USER_WARNING);
		return false;
	}

	// Extract FTP connection details
	$host = $config['host'];
	$username = $config['username'];
	$password = $config['password'];
	$port = isset($config['port']) ? (int) $config['port'] : 21;
	$remote_base_path = rtrim($config['remotePath'], '/');

	// Determine the path relative to the remotePath
	$remainder_path = preg_replace('/^\.\.\/\.\.\/[^\/]+\//', '', $relative_path, 1);

	// Build the full remote file path
	$remote_file_path = $remote_base_path . '/' . $remainder_path;

	// Connect to the FTP server
	$ftp_conn = ftp_connect($host, $port, 90); // 90 seconds timeout
	if (!$ftp_conn) {
		trigger_error("Could not connect to FTP server: $host", E_USER_WARNING);
		return false;
	}

	// Login to the FTP server
	$login_result = ftp_login($ftp_conn, $username, $password);
	if (!$login_result) {
		ftp_close($ftp_conn);
		trigger_error('FTP login failed.', E_USER_WARNING);
		return false;
	}

	// Enable passive mode
	ftp_pasv($ftp_conn, true);

	// Change the permissions of the remote file
	$chmod_result = ftp_chmod($ftp_conn, $mode, $remote_file_path);

	// Close FTP connection
	ftp_close($ftp_conn);

	return $chmod_result;
	*/

	// NEW: reuse the shared rclone.conf based FTP client (same host/TLS/passive options)
	$ftpClient = FTPClient::getInstance($domain);

	if (!$ftpClient || !$ftpClient->ftp_conn) {
		trigger_error('Could not establish FTP connection.', E_USER_WARNING);
		return false;
	}

	$remote_file_path = $ftpClient->getRemoteFilePath($relative_path);

	return ftp_chmod($ftpClient->ftp_conn, $mode, $remote_file_path);
}

/**
 * Function to emulate PHP's file function over FTP.
 *
 * @param string $relative_path The relative path to the remote file (e.g., "../../theodora.com/path/path/path/index.html").
 * @param int $flags Optional flags to modify the behavior of the function.
 * @return array|false An array of lines from the file on success, or false on failure.
 */
function file_or_ftp($relative_path, $flags = 0)
{
	// Use the file_get_contents_or_ftp function to retrieve the file contents
	$contents = file_get_contents_or_ftp($relative_path);

	if ($contents === false) {
		return false;
	}

	// Split the contents into an array of lines
	$lines = explode("\n", $contents);

	// Handle the FILE_IGNORE_NEW_LINES flag
	if ($flags & FILE_IGNORE_NEW_LINES) {
		$lines = array_map('rtrim', $lines);
	}

	// Handle the FILE_SKIP_EMPTY_LINES flag
	if ($flags & FILE_SKIP_EMPTY_LINES) {
		$lines = array_filter($lines, 'strlen');
	}

	return $lines;
}

function syncInventory(FTPClient $client, string $root, bool $remote, array &$blocked): array {
    $dirs = explode(' ', '.git .codex .codex-attachments .cortex .codex-remote-attachments .qodo .skia .tmp tmp .vscode .vs .idea .intellijplatform .zed node_modules dist build .gradle .gradle-runtime out output test tests test-files tessdata dictionaries models models-v3 reports logs error-logs .obsidian wp-admin wp-content wp-includes vendor font-awesome ckeditor cache');
    $patterns = explode(' ', 'composer.phar rclone.conf env .env .env.* sftp.json auth.json wp-config.php passwd.txt smtp-*.txt *.sql *.bak *.tmp tmp *.zip *.7z *.rar *.tar *.gz *.gzip *.tgz output.* output-* .codex .cortex *.log error_log error.log.* errors.log.* analytics.csv app-stats.csv users.json email-list.json products.json state.json /common/ftp.php /users/** /.well-known/appspecific/com.chrome.devtools.json /*.csv /*.json /*.txt');
    $stack = [''];
    $files = [];
    while ($stack) {
        $prefix = array_pop($stack);
        $dir = $root . '/' . $prefix;
        $rows = $remote ? $client->listDirectoryEntries($dir) : scandir($dir);
        if ($rows === false) throw new \RuntimeException('Cannot list ' . $dir);
        foreach ($rows as $row) {
            $name = $remote ? $row['name'] : $row;
            if ($name === '.' || $name === '..' || $name === '') continue;
            if (strpbrk($name, '/\\') !== false || preg_match('~[\x00-\x1f<>:"|?*]|[ .]$|^(?:con|nul|aux|prn|com[1-9]|lpt[1-9])(?:\.|$)~i', $name)) continue;
            $path = $prefix . $name;
            $absolute = $root . '/' . $path;
            $lower = strtolower($path);
            if ($lower === 'users' || in_array(strtolower($name), $dirs, true)) continue;
            foreach ($patterns as $pattern) {
                if (fnmatch($pattern, strtolower($pattern[0] === '/' ? '/' . $path : $name), FNM_PATHNAME)) continue 2;
            }
            $type = $remote ? strtolower($row['type'] ?? '') :
                (is_link($absolute) ? 'link' : filetype($absolute));
            if ($type === 'dir') {
                $stack[] = $path . '/';
            } elseif ($type === 'file') {
                if ($remote) {
                    $time = \DateTimeImmutable::createFromFormat('!YmdHis', substr($row['modify'] ?? '', 0, 14), new \DateTimeZone('UTC'));
                    $mtime = $time ? $time->getTimestamp() : $client->getFileMTime($absolute);
                    $size = isset($row['size']) ? (int)$row['size'] : $client->getFileSize($absolute);
                } else {
                    $mtime = filemtime($absolute);
                    $size = filesize($absolute);
                }
                if ($mtime === false || $size === false) throw new \RuntimeException('Cannot stat ' . $path);
                $files[$path] = [$size, $mtime];
            } else {
                $blocked[$lower] = true;
            }
        }
    }
    return $files;
}

function syncAction(?array $local, ?array $server, ?array $old): string {
    if (!$local || !$server) {
        if ($old) return 'omit';
        return $local ? 'up' : 'down';
    }
    if ($old) {
        if ([$local, $server] === $old) return 'same';
        if ($local === $old[0]) return 'down';
        if ($server === $old[1]) return 'up';
        // ALERT: Κανόνας του Ανδρέα. Αν άλλαξαν και τα δύο αντίγραφα, ανεβάζουμε το τοπικό.
        return 'up';
    }
    if (!$local[1] || !$server[1]) return 'omit';
    if ($local[1] === $server[1]) {
        return !$old && $local[0] === $server[0] ? 'same' : 'omit';
    }
    return $local[1] > $server[1] ? 'up' : 'down';
}

function syncWebsite(FTPClient $client, string $root, bool $skipNewDownloads = false): void {
    $remote = $client->getRemoteBasePath();
    $stateDir = getenv('LOCALAPPDATA') . '/EraOnSync/' . basename($root);
    $config = $root . '/rclone.conf';
    if (!is_dir($stateDir) && !mkdir($stateDir, 0700, true)) throw new \RuntimeException('Cannot create state directory.');
    $lock = fopen($stateDir . '/sync.lock', 'c');
    if (!$lock || !flock($lock, LOCK_EX | LOCK_NB)) throw new \RuntimeException('Another sync is running.');
    $file = $stateDir . '/state.json';
    $ini = parse_ini_file($config, true, INI_SCANNER_RAW);
    $mapping = $ini['my-project']['remote'] ?? '';
    if ($mapping === '') throw new \RuntimeException('Missing site mapping.');
    $identity = hash('sha256', $root . '|' . $mapping . '|' . ($ini['my-server']['host'] ?? '') . '|' . ($ini['my-server']['user'] ?? ''));
    $saved = is_file($file) ? json_decode(file_get_contents($file), true, 512, JSON_THROW_ON_ERROR) : ['site' => $identity, 'files' => []];
    if ($saved['site'] !== $identity) throw new \RuntimeException('Site mapping changed.');
    $blocked = [];
    $local = syncInventory($client, $root, false, $blocked);
    $server = syncInventory($client, $remote, true, $blocked);
    $paths = array_keys($local + $server);
    $seen = [];
    foreach ($paths as $path) {
        $prefix = '';
        foreach (explode('/', (string)$path) as $piece) {
            $prefix = ltrim($prefix . '/' . $piece, '/');
            $key = strtolower($prefix);
            if (isset($seen[$key]) && $seen[$key] !== $prefix) $blocked[$key] = true;
            if ($prefix !== (string)$path && (isset($local[$prefix]) || isset($server[$prefix]))) $blocked[$key] = true;
            $seen[$key] = $prefix;
        }
    }
    $history = $saved['files'];
    $queue = ['up' => [], 'down' => []];
    foreach ($paths as $path) {
        for ($prefix = (string)$path; $prefix !== '.'; $prefix = dirname($prefix)) {
            if (isset($blocked[strtolower($prefix)])) continue 2;
        }
        $a = $local[$path] ?? null;
        $b = $server[$path] ?? null;
        if ($skipNewDownloads && $a === null) continue;
        $choice = syncAction($a, $b, $history[$path] ?? null);
        if ($choice === 'same') $history[$path] = [$a, $b];
        if (isset($queue[$choice])) $queue[$choice][] = (string)$path;
    }
    foreach ($queue as $direction => $batch) {
        echo ($direction === 'up' ? 'Upload' : 'Download'), ' (', count($batch), ')', PHP_EOL;
        foreach ($batch as $name) {
            echo '  ', $name, PHP_EOL;
        }
    }
    $history = array_intersect_key($history, $local + $server);
    $commit = static function () use (&$history, $identity, $file): void {
        $data = json_encode(['site' => $identity, 'files' => $history], JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE);
        if (file_put_contents($file . '.new', $data) !== strlen($data) || !rename($file . '.new', $file))
            throw new \RuntimeException('Cannot commit sync history.');
    };
    $commit();
    $failed = 0;
    $ready = [];
    foreach ($queue as $direction => $batch) {
        $fromDisk = $direction === 'up';
        foreach ($batch as $name) {
            try {
                $disk = $root . '/' . $name;
                $target = $remote . '/' . $name;
                $parent = dirname($fromDisk ? $target : $disk);
                if (!isset($ready[$direction][$parent])) {
                    $ok = $fromDisk ? $client->createRemoteDirectory($parent) :
                        (is_dir($parent) || mkdir($parent, 0777, true));
                    if (!$ok) throw new \RuntimeException('Cannot prepare ' . $parent);
                    $ready[$direction][$parent] = true;
                }
                echo ($fromDisk ? 'Uploading: ' : 'Downloading: '), $name, PHP_EOL;
                if ($fromDisk) {
                    for ($attempt = 0; !@ftp_put($client->ftp_conn, $target, $disk, FTP_BINARY); $attempt++) {
                        if ($attempt >= 2 || !$client->reconnect())
                            throw new \RuntimeException('Transfer failed: ' . $name);
                    }
                    clearstatcache();
                    $source = $local[$name];
                    if ([filesize($disk), filemtime($disk)] !== $source || $client->getFileSize($target) !== $source[0])
                        throw new \RuntimeException('Upload verification failed: ' . $name);
                    $client->setModificationTime($target, $source[1]);
                    $mtime = $client->getFileMTime($target);
                    if ($mtime === false) throw new \RuntimeException('Cannot verify timestamp: ' . $name);
                    $history[$name] = [$source, [$source[0], $mtime]];
                } else {
                    $source = $server[$name];
                    $limit = ini_parse_quantity(ini_get('memory_limit'));
                    if ($limit > 0 && $source[0] + 2097152 > $limit - memory_get_usage(true))
                        throw new \RuntimeException('Insufficient PHP memory for download: ' . $name);
                    $buffer = fopen('php://memory', 'w+b');
                    if (!$buffer) throw new \RuntimeException('Cannot open download buffer.');
                    try {
                        for ($attempt = 0; true; $attempt++) {
                            ftruncate($buffer, 0);
                            rewind($buffer);
                            if (@ftp_fget($client->ftp_conn, $buffer, $target, FTP_BINARY)) break;
                            if ($attempt >= 2 || !$client->reconnect())
                                throw new \RuntimeException('Transfer failed: ' . $name);
                        }
                        if (ftell($buffer) !== $source[0]) throw new \RuntimeException('Downloaded size mismatch.');
                        $sameContent = false;
                        if (isset($local[$name]) && $local[$name][0] === $source[0]) {
                            rewind($buffer);
                            $hash = hash_init('sha256');
                            if (hash_update_stream($hash, $buffer) !== $source[0])
                                throw new \RuntimeException('Cannot hash downloaded file.');
                            $sameContent = hash_final($hash) === hash_file('sha256', $disk);
                        }
                        if (!$sameContent) {
                            rewind($buffer);
                            if (file_put_contents($disk, $buffer, LOCK_EX) !== $source[0])
                                throw new \RuntimeException('Cannot write downloaded file: ' . $name);
                            if (!touch($disk, $source[1])) throw new \RuntimeException('Cannot set downloaded timestamp.');
                        }
                    } finally {
                        fclose($buffer);
                    }
                    clearstatcache(true, $disk);
                    $history[$name] = [[filesize($disk), filemtime($disk)], $source];
                }
            } catch (\RuntimeException | \ErrorException $error) {
                ++$failed;
                fwrite(STDERR, "Failed [$direction] {$name}: " . $error->getMessage() . PHP_EOL);
                continue;
            }
            $commit();
        }
    }

    if ($failed) throw new \RuntimeException("Sync completed with $failed failed file(s).");
}


// Only direct CLI execution performs uploads; inclusion has no cwd side effects.
if (php_sapi_name() !== 'cli' || realpath($_SERVER['SCRIPT_FILENAME'] ?? '') !== __FILE__) return;

try {
$project = dirname(__DIR__);
$connections = 2;
for ($i = 1; $i < count($argv); $i++) {
    if ($argv[$i] === '-dr') {
        if (!isset($argv[$i + 1]) || str_starts_with($argv[$i + 1], '-')) throw new \RuntimeException('-dr requires a project directory.');
        $project = realpath($argv[++$i]);
    }
    elseif ($argv[$i] === '--connections' && isset($argv[$i + 1])) $connections = $argv[++$i];
}
if (!ctype_digit((string) $connections) || $connections < 1 || $connections > 20) throw new \RuntimeException('--connections must be 1-20.');
if (!$project || !is_dir($project)) throw new \RuntimeException('Invalid project directory. Usage: php ftp.php [-dr <project directory>] (default: parent directory of this script)');
define('DR_PARAMETER', $project);
if (in_array('--sync', $argv, true)) {
    $client = FTPClient::getInstance(basename($project));
    if (!$client->ftp_conn) throw new \RuntimeException('FTP connection failed.');
    syncWebsite($client, $project, in_array('--no-new-downloads', $argv, true));
    return;
}
require_once __DIR__ . '/../../hdouleiamou.gr/common/functions.php';
if (!function_exists('ftp_connect')) throw new \RuntimeException('Enable the PHP FTP extension to upload files.');
$uploadClient = FTPClient::getInstance(basename($project));
if (!$uploadClient->ftp_conn) throw new \RuntimeException('FTP connection failed.');
$uploadListings = [];
$failedCount = 0;
$uploadQueue = [];

//set global
// Reject Codex directories before recursion, so their contents are never enumerated.
$files = (static function ($root) {
    $excludedDirectories = [
		'.git', '.codex', '.codex-attachments', '.cortex', '.codex-remote-attachments', '.qodo', '.skia', '.tmp', 'tmp',
		'.vscode', '.vs', '.idea', '.intellijplatform', '.zed', 'node_modules',
		'dist', 'build', '.gradle', '.gradle-runtime',
		'out', 'output', 'test', 'tests', 'test-files',
		'tessdata', 'dictionaries', 'models', 'models-v3', 'reports', 'logs', 'error-logs'
	];
    $excludedDirectories = array_merge($excludedDirectories, ['.obsidian', 'wp-admin', 'wp-content', 'wp-includes', 'vendor', 'font-awesome', 'ckeditor', 'cache']);
    $directory = new \RecursiveDirectoryIterator($root, \FilesystemIterator::SKIP_DOTS);
    $filtered = new \RecursiveCallbackFilterIterator($directory, static function ($entry) use ($root, $excludedDirectories) {
        $relative = ltrim(substr(str_replace('\\', '/', $entry->getPathname()), strlen(rtrim(str_replace('\\', '/', $root), '/'))), '/');
        if ($entry->isDir() && (in_array(strtolower($entry->getFilename()), $excludedDirectories, true) || strtolower($relative) === 'users')) {
            return false;
        }
        return true;
    });
    $iterator = new \RecursiveIteratorIterator($filtered, \RecursiveIteratorIterator::LEAVES_ONLY, \RecursiveIteratorIterator::CATCH_GET_CHILD);
    foreach ($iterator as $entry) {
        if (!$entry->isDir()) yield $entry->getPathname();
    }
})(DR_PARAMETER);

foreach ($files as $file) {
    for ($uploadAttempt = 0; $uploadAttempt < 2; $uploadAttempt++) {
    try {

	$file = normalize_path($file);
	$skipLabel = ltrim(substr($file, strlen(rtrim(normalize_path(DR_PARAMETER), '/'))), '/');

	// Sync-Server exclusions, in addition to the legacy exclusions below.
	// Compare relative paths case-insensitively, as rclone --ignore-case does.
	$sync_relative_path = strtolower(ltrim(substr($file, strlen(rtrim(normalize_path(DR_PARAMETER), '/'))), '/'));
	$sync_parts = explode('/', $sync_relative_path);
	$sync_name = array_pop($sync_parts);
	$sync_ignored_directories = [
		'.git', '.codex', '.codex-attachments', '.cortex', '.codex-remote-attachments', '.qodo', '.skia', '.tmp', 'tmp',
		'.vscode', '.vs', '.idea', '.intellijplatform', '.zed', 'node_modules',
		'dist', 'build', '.gradle', '.gradle-runtime',
		'out', 'output', 'test', 'tests', 'test-files',
		'tessdata', 'dictionaries', 'models', 'models-v3', 'reports', 'logs', 'error-logs'
	];
	if (array_intersect($sync_parts, $sync_ignored_directories)
		|| $sync_relative_path === 'users' || str_starts_with($sync_relative_path, 'users/')
		|| $sync_relative_path === 'common/ftp.php'
		|| $sync_relative_path === '.well-known/appspecific/com.chrome.devtools.json'
		|| (strpos($sync_relative_path, '/') === false && preg_match('/\.(csv|json|txt)$/', $sync_name))) {
		continue 2;
	}
	$sync_ignored_files = [
		'composer.phar', 'rclone.conf', 'env', '.env', '.env.*', 'sftp.json', 'auth.json',
		'wp-config.php', 'passwd.txt', 'smtp-*.txt', '*.sql', '*.bak', '*.tmp', 'tmp',
		'*.zip', '*.7z', '*.rar', '*.tar', '*.gz', '*.gzip', '*.tgz',
		'output.*', 'output-*', '.codex', '.cortex', '*.log', 'error_log',
		'error.log.*', 'errors.log.*', 'analytics.csv', 'app-stats.csv',
		'users.json', 'email-list.json', 'products.json'
	];
	foreach ($sync_ignored_files as $sync_pattern) {
		$sync_regex = '/^' . str_replace('\*', '.*', preg_quote($sync_pattern, '/')) . '$/D';
		if (preg_match($sync_regex, $sync_name)) {
			continue 3;
		}
	}

	// Match directory components relative to the project, never its parent name.
    $legacyDirectories = ['.obsidian', 'wp-admin', 'wp-content', 'wp-includes', 'vendor', 'font-awesome', 'ckeditor', 'cache'];
    if (array_intersect($sync_parts, $legacyDirectories)) {
        continue 2;
    }

    // Define project root for accurate skipping
	$project_root = normalize_path(DR_PARAMETER);

	// skip db.json on project root
	if (normalize_path($file) === $project_root . '/db.json') {
		continue 2;
	}

	// skip users folder on project root
	if (normalize_path($file) === $project_root . '/users') {
		continue 2;
	}

    if (is_link($file)) throw new \RuntimeException('Symlink not supported: ' . $file);
    $relative = ltrim(substr($file, strlen(rtrim(normalize_path(DR_PARAMETER), '/'))), '/');
    $target = rtrim($uploadClient->getRemoteBasePath(), '/') . '/' . $relative;
    $directory = dirname($target);
    if (!isset($uploadListings[$directory])) {
        if (!$uploadClient->createRemoteDirectory($directory)) throw new \RuntimeException('Cannot access remote directory: ' . $directory);
        $names = $uploadClient->listDirectory($directory);
        if ($names === false) throw new \RuntimeException('Cannot list remote directory: ' . $directory);
        $uploadListings[$directory] = array_fill_keys(array_map('basename', $names), true);
    }
    $localSize = filesize($file);
    $localTime = filemtime($file);
    if ($localSize === false || $localTime === false) throw new \RuntimeException('Cannot stat local file: ' . $file);
    if (isset($uploadListings[$directory][basename($target)])) {
        $remoteSize = $uploadClient->getFileSize($target);
        if ($remoteSize === false) throw new \RuntimeException('Cannot read remote size; FTP connection may have closed: ' . $target);
        $remoteTime = $uploadClient->getFileMTime($target);
        if ($remoteSize === false || $remoteTime === false) throw new \RuntimeException('Cannot stat remote file: ' . $target);
        // FileZilla: overwrite if size differs OR source is newer.
        if ($localSize === $remoteSize && $localTime <= $remoteTime) {
            continue 2;
        }
    }
    $uploadQueue[] = compact('file', 'relative', 'target', 'localSize', 'localTime');
    break;
    } catch (\Throwable $fileError) {
        if ($uploadAttempt === 0) {
            $uploadListings = [];
            fwrite(STDERR, 'Reconnecting before retry: ' . $skipLabel . PHP_EOL);
            if ($uploadClient->reconnect()) continue;
        }
        $failedCount++;
        // Discard cached listings after a partial or failed transfer.
        $uploadListings = [];
        fwrite(STDERR, 'Skipped after error: ' . $skipLabel . ': ' . $fileError->getMessage() . PHP_EOL);
        continue;
    }
}
}
foreach ($uploadQueue as $job) {
    for ($attempt = 0; $attempt < 2; $attempt++) {
        try {
            clearstatcache(true, $job['file']);
            if (filesize($job['file']) !== $job['localSize'] || filemtime($job['file']) !== $job['localTime']) {
                throw new \RuntimeException('Local file changed after checking.');
            }
            echo 'Uploading: ', $job['relative'], PHP_EOL;
            if (!@ftp_put($uploadClient->ftp_conn, $job['target'], $job['file'], FTP_BINARY)) {
                throw new \RuntimeException('Upload failed.');
            }
            clearstatcache(true, $job['file']);
            if (filesize($job['file']) !== $job['localSize'] || filemtime($job['file']) !== $job['localTime']) {
                throw new \RuntimeException('Local file changed during upload.');
            }
            if ($uploadClient->getFileSize($job['target']) !== $job['localSize']) {
                throw new \RuntimeException('Remote size mismatch.');
            }
            if (!$uploadClient->setModificationTime($job['target'], $job['localTime'])) {
                fwrite(STDERR, 'Notice: server did not preserve timestamp: ' . $job['relative'] . PHP_EOL);
            }
            break;
        } catch (\Throwable $error) {
            if ($attempt === 0 && $uploadClient->reconnect()) continue;
            $failedCount++;
            fwrite(STDERR, 'Failed: ' . $job['relative'] . ': ' . $error->getMessage() . PHP_EOL);
            break;
        }
    }
}

exit($failedCount > 0 ? 1 : 0);
} catch (\Throwable $error) {
    fwrite(STDERR, 'FTP: ' . $error->getMessage() . PHP_EOL);
    exit(1);
}
